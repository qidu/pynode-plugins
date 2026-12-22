import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { BrowserError, asBrowserError } from '../errors.js';
import { actionExpression, conditionExpression, REF_ATTRIBUTE, snapshotExpression } from '../page-script.js';
import { assertNavigationAllowed } from '../policy.js';

export class PlaywrightBackend {
  constructor(config) {
    this.config = config;
    this.name = 'playwright';
    this.driverVersion = '1.66.1';
    this.browserVersion = null;
    this.browser = null;
    this.context = null;
    this.keys = new WeakMap();
    this.downloads = [];
    this.options = null;
  }

  async createSession(options) {
    this.options = options;
    await fs.mkdir(options.artifactsDir, { recursive: true });
    const launchOptions = {
      headless: !options.visible,
      ...(this.config.chromePath ? { executablePath: this.config.chromePath } : {}),
    };
    if (options.allowPersistentProfile) {
      await fs.mkdir(options.profileDir, { recursive: true });
      this.context = await chromium.launchPersistentContext(options.profileDir, {
        ...launchOptions,
        acceptDownloads: options.allowDownloads,
        downloadsPath: options.artifactsDir,
      });
      this.browser = this.context.browser();
    } else {
      this.browser = await chromium.launch(launchOptions);
      this.context = await this.browser.newContext({
        acceptDownloads: options.allowDownloads,
      });
    }
    this.browserVersion = this.browser?.version() || 'unknown';
    this.context.setDefaultTimeout(options.navigationTimeoutMs);
    this.context.setDefaultNavigationTimeout(options.navigationTimeoutMs);

    await this.context.route('**/*', async route => {
      const value = route.request().url();
      if (value.startsWith('about:') || value.startsWith('data:') || value.startsWith('blob:')) {
        await route.continue();
        return;
      }
      try {
        assertNavigationAllowed(value, options.allowedOrigins);
        await route.continue();
      } catch {
        await route.abort('blockedbyclient');
      }
    });

    this.context.on('page', page => {
      page.on('dialog', async dialog => {
        await dialog.dismiss().catch(() => {});
      });
      page.on('download', async download => {
        if (!options.allowDownloads) {
          await download.cancel().catch(() => {});
          return;
        }
        const suggested = path.basename(download.suggestedFilename()).replace(/[^\w. -]/g, '_');
        const artifactPath = path.join(options.artifactsDir, `${crypto.randomUUID()}-${suggested}`);
        await download.saveAs(artifactPath);
        this.downloads.push({ artifactPath, suggestedFilename: suggested });
        if (this.downloads.length > 20) this.downloads.shift();
      });
    });
  }

  keyFor(page) {
    if (!this.keys.has(page)) this.keys.set(page, crypto.randomUUID());
    return this.keys.get(page);
  }

  async createPage() {
    const page = await this.context.newPage();
    return { key: this.keyFor(page), handle: page };
  }

  async listPages() {
    return this.context.pages().map(page => ({
      key: this.keyFor(page),
      handle: page,
      url: page.url(),
    }));
  }

  async navigate(page, url) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
    } catch (error) {
      throw asBrowserError(error, 'NAVIGATION_FAILED');
    }
  }

  async history(page, action) {
    const response = action === 'back' ? await page.goBack({ waitUntil: 'domcontentloaded' }) : await page.goForward({ waitUntil: 'domcontentloaded' });
    if (!response) throw new BrowserError('NAVIGATION_FAILED', `No ${action} history entry is available`);
  }

  async reload(page) {
    await page.reload({ waitUntil: 'domcontentloaded' });
  }

  async metadata(page) {
    return {
      url: page.url(),
      title: await page.title().catch(() => ''),
      readyState: await page.evaluate('document.readyState').catch(() => 'unknown'),
    };
  }

  async snapshot(page, options) {
    return page.evaluate(snapshotExpression(options));
  }

  locator(page, ref) {
    return page.locator(`[${REF_ATTRIBUTE}="${ref}"]`).first();
  }

  async performAction(page, action) {
    const locator = this.locator(page, action.ref);
    const timeout = this.options.navigationTimeoutMs;
    try {
      if (action.type === 'click') {
        await locator.click({ timeout });
        return { ok: true };
      }
      if (action.type === 'type') {
        await locator.fill(action.text || '', { timeout });
        return { ok: true };
      }
      if (action.type === 'select') {
        const value = await locator.selectOption(action.values || [], { timeout });
        return { ok: true, value };
      }
      if (action.type === 'scroll') {
        if (action.ref) {
          await locator.scrollIntoViewIfNeeded({ timeout });
          if (action.x || action.y) await page.mouse.wheel(action.x || 0, action.y || 0);
        } else {
          await page.mouse.wheel(action.x || 0, action.y || 0);
        }
        return { ok: true };
      }
      return page.evaluate(actionExpression(action));
    } catch (error) {
      throw asBrowserError(error, 'ACTION_FAILED');
    }
  }

  async wait(page, condition, timeoutMs) {
    try {
      if (condition.type === 'navigation') {
        await page.waitForLoadState('load', { timeout: timeoutMs });
      } else {
        await page.waitForFunction(conditionExpression(condition), undefined, {
          timeout: timeoutMs,
          polling: 100,
        });
      }
      return { timedOut: false };
    } catch (error) {
      if (error?.name === 'TimeoutError') {
        throw new BrowserError('ACTION_TIMEOUT', `Wait condition timed out after ${timeoutMs}ms`);
      }
      throw asBrowserError(error, 'ACTION_FAILED');
    }
  }

  async screenshot(page, options) {
    return page.screenshot({
      type: 'png',
      fullPage: Boolean(options.fullPage),
      timeout: this.options.navigationTimeoutMs,
    });
  }

  async closePage(page) {
    await page.close();
  }

  capabilities() {
    return {
      multiplePages: true,
      screenshots: true,
      downloads: this.options?.allowDownloads || false,
      downloadArtifacts: this.downloads.map(download => ({ ...download })),
      networkInterception: true,
      nativeWebView: false,
      takeover: this.options?.visible || false,
    };
  }

  async closeSession() {
    if (this.context) await this.context.close().catch(() => {});
    if (this.browser) await this.browser.close().catch(() => {});
    this.context = null;
    this.browser = null;
  }
}
