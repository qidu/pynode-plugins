import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { CdpClient } from '../cdp-client.js';
import { BrowserError } from '../errors.js';
import { actionExpression, conditionExpression, metadataExpression, snapshotExpression } from '../page-script.js';
import { assertNavigationAllowed } from '../policy.js';

async function executablePath(configured) {
  const candidates = [
    configured,
    process.env.CHROME_PATH,
    process.platform === 'darwin' && '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    process.platform === 'darwin' && '/Applications/Chromium.app/Contents/MacOS/Chromium',
    process.platform === 'win32' && path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.platform === 'win32' && path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.platform === 'linux' && '/usr/bin/google-chrome',
    process.platform === 'linux' && '/usr/bin/chromium',
    chromium.executablePath(),
  ].filter(Boolean);
  const found = candidates.find(candidate => existsSync(candidate));
  if (!found) throw new BrowserError('CHROME_NOT_FOUND', 'No Chrome or Chromium executable found; set PYNODE_BROWSER_CHROME_PATH');
  return found;
}

async function waitForFile(filePath, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode) throw new BrowserError('CHROME_START_FAILED', 'Chrome exited before opening DevTools');
    try {
      return await fs.readFile(filePath, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await delay(50);
  }
  throw new BrowserError('CHROME_START_TIMEOUT', `Timed out waiting for ${filePath}`);
}

export class ChromeCdpBackend {
  constructor(config) {
    this.config = config;
    this.name = 'chrome-cdp';
    this.driverVersion = 'raw-cdp';
    this.browserVersion = null;
    this.options = null;
    this.child = null;
    this.client = null;
    this.browserContextId = null;
    this.pages = new Map();
    this.closing = false;
  }

  async createSession(options) {
    this.options = options;
    await fs.mkdir(options.profileDir, { recursive: true });
    await fs.mkdir(options.artifactsDir, { recursive: true });
    const executable = await executablePath(this.config.chromePath);
    const args = [
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${options.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-session-crashed-bubble',
      '--disable-features=Translate',
      ...(options.visible ? [] : ['--headless=new']),
      'about:blank',
    ];
    this.child = spawn(executable, args, {
      detached: process.platform !== 'win32',
      stdio: 'ignore',
      env: { ...process.env },
    });
    const activePort = await waitForFile(path.join(options.profileDir, 'DevToolsActivePort'), this.child, options.navigationTimeoutMs);
    const [port] = activePort.trim().split(/\r?\n/);
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    this.browserVersion = version.Browser || 'unknown';
    if (!version.webSocketDebuggerUrl) throw new BrowserError('CHROME_START_FAILED', 'Chrome did not expose a browser WebSocket URL');
    this.client = new CdpClient(version.webSocketDebuggerUrl, { timeoutMs: options.navigationTimeoutMs });
    await this.client.connect();
    this.client.on('Fetch.requestPaused', async (params, sessionId) => {
      try {
        assertNavigationAllowed(params.request.url, options.allowedOrigins);
        await this.client.send('Fetch.continueRequest', { requestId: params.requestId }, sessionId);
      } catch {
        await this.client.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'AccessDenied' }, sessionId).catch(() => {});
      }
    });
    this.client.on('Target.targetDestroyed', params => {
      this.pages.delete(params.targetId);
    });
    const created = await this.client.send('Target.createBrowserContext', {
      disposeOnDetach: true,
      ...(options.allowDownloads ? { downloadPath: options.artifactsDir } : {}),
    });
    this.browserContextId = created.browserContextId;
    await this.client.send('Browser.setDownloadBehavior', {
      behavior: options.allowDownloads ? 'allowAndName' : 'deny',
      ...(options.allowDownloads ? { downloadPath: options.artifactsDir } : {}),
      eventsEnabled: true,
    }).catch(() => {});
  }

  async attachPage(targetId) {
    if (this.pages.has(targetId)) return this.pages.get(targetId);
    const attached = await this.client.send('Target.attachToTarget', { targetId, flatten: true });
    const page = {
      key: targetId,
      targetId,
      sessionId: attached.sessionId,
    };
    await this.client.send('Page.enable', {}, page.sessionId);
    await this.client.send('Runtime.enable', {}, page.sessionId);
    await this.client.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, page.sessionId);
    this.pages.set(targetId, page);
    return page;
  }

  async createPage() {
    const created = await this.client.send('Target.createTarget', {
      url: 'about:blank',
      browserContextId: this.browserContextId,
    });
    const page = await this.attachPage(created.targetId);
    return { key: page.key, handle: page };
  }

  async listPages() {
    const result = await this.client.send('Target.getTargets');
    const pages = [];
    for (const target of result.targetInfos) {
      if (target.type !== 'page' || target.browserContextId !== this.browserContextId) continue;
      const page = await this.attachPage(target.targetId);
      pages.push({ key: page.key, handle: page });
    }
    return pages;
  }

  async evaluate(page, expression) {
    const result = await this.client.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    }, page.sessionId);
    if (result.exceptionDetails) {
      throw new BrowserError('PAGE_SCRIPT_FAILED', result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Page script failed');
    }
    return result.result?.value;
  }

  waitForLoadEvent(page) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new BrowserError('ACTION_TIMEOUT', 'Page load timed out'));
      }, this.options.navigationTimeoutMs);
      const unsubscribe = this.client.on('Page.loadEventFired', (params, sessionId) => {
        if (sessionId !== page.sessionId) return;
        clearTimeout(timer);
        unsubscribe();
        resolve();
      });
    });
  }

  async navigate(page, url) {
    const loaded = this.waitForLoadEvent(page);
    loaded.catch(() => {});
    const result = await this.client.send('Page.navigate', { url }, page.sessionId);
    if (result.errorText) throw new BrowserError('NAVIGATION_FAILED', result.errorText);
    await loaded;
  }

  async history(page, action) {
    const history = await this.client.send('Page.getNavigationHistory', {}, page.sessionId);
    const index = history.currentIndex + (action === 'back' ? -1 : 1);
    const entry = history.entries[index];
    if (!entry) throw new BrowserError('NAVIGATION_FAILED', `No ${action} history entry is available`);
    await this.client.send('Page.navigateToHistoryEntry', { entryId: entry.id }, page.sessionId);
    const deadline = Date.now() + this.options.navigationTimeoutMs;
    while (Date.now() < deadline) {
      const current = await this.client.send('Page.getNavigationHistory', {}, page.sessionId);
      if (current.currentIndex === index && await this.evaluate(page, conditionExpression({ type: 'navigation' }))) return;
      await delay(50);
    }
    throw new BrowserError('ACTION_TIMEOUT', `Timed out waiting for ${action} navigation`);
  }

  async reload(page) {
    const loaded = this.waitForLoadEvent(page);
    loaded.catch(() => {});
    await this.client.send('Page.reload', { ignoreCache: false }, page.sessionId);
    await loaded;
  }

  async metadata(page) {
    return this.evaluate(page, metadataExpression());
  }

  async snapshot(page, options) {
    return this.evaluate(page, snapshotExpression(options));
  }

  async performAction(page, action) {
    return this.evaluate(page, actionExpression(action));
  }

  async wait(page, condition, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.evaluate(page, conditionExpression(condition))) return { timedOut: false };
      await delay(100);
    }
    throw new BrowserError('ACTION_TIMEOUT', `Wait condition timed out after ${timeoutMs}ms`);
  }

  async screenshot(page, options) {
    let clip;
    if (options.fullPage) {
      const metrics = await this.client.send('Page.getLayoutMetrics', {}, page.sessionId);
      const size = metrics.cssContentSize || metrics.contentSize;
      clip = { x: 0, y: 0, width: size.width, height: size.height, scale: 1 };
    }
    const result = await this.client.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: Boolean(options.fullPage),
      ...(clip ? { clip } : {}),
    }, page.sessionId);
    return Buffer.from(result.data, 'base64');
  }

  async closePage(page) {
    this.pages.delete(page.targetId);
    await this.client.send('Target.closeTarget', { targetId: page.targetId });
  }

  capabilities() {
    return {
      multiplePages: true,
      screenshots: true,
      downloads: this.options?.allowDownloads || false,
      downloadArtifacts: [],
      networkInterception: true,
      nativeWebView: false,
      takeover: this.options?.visible || false,
    };
  }

  async closeSession() {
    if (this.closing) return;
    this.closing = true;
    if (this.client) {
      await this.client.send('Browser.close').catch(() => {});
      await this.client.close();
    }
    if (this.child && this.child.exitCode === null && !this.child.signalCode) {
      const exited = Promise.withResolvers();
      this.child.once('exit', exited.resolve);
      await Promise.race([exited.promise, delay(3000)]);
      if (this.child.exitCode === null && !this.child.signalCode) {
        if (process.platform === 'win32') this.child.kill('SIGKILL');
        else process.kill(-this.child.pid, 'SIGKILL');
      }
    }
    this.pages.clear();
    if (!this.options?.allowPersistentProfile && path.basename(this.options.profileDir).startsWith('pynode-browser-')) {
      await fs.rm(this.options.profileDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
