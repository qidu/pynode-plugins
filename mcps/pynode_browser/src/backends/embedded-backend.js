import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { BrowserError } from '../errors.js';
import { actionExpression, conditionExpression, snapshotExpression } from '../page-script.js';

export class EmbeddedBackend {
  constructor(config) {
    this.config = config;
    this.name = 'embedded';
    this.driverVersion = 'tauri-webview-http-v1';
    this.browserVersion = null;
    this.alwaysVisible = true;
    this.options = null;
    this.baseUrl = null;
    this.nativeCapabilities = {};
  }

  async request(method, route, body = undefined) {
    let response;
    try {
      response = await fetch(new URL(route, this.baseUrl), {
        method,
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(this.config.embeddedToken ? { Authorization: `Bearer ${this.config.embeddedToken}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.options?.navigationTimeoutMs || 30000),
      });
    } catch (error) {
      throw new BrowserError('EMBEDDED_CONTROLLER_UNAVAILABLE', error.message);
    }
    const text = await response.text();
    const value = text ? JSON.parse(text) : {};
    if (!response.ok) {
      throw new BrowserError(value.error?.code || 'EMBEDDED_CONTROLLER_ERROR', value.error?.message || `Native controller returned HTTP ${response.status}`, value.error?.details);
    }
    return value;
  }

  async createSession(options) {
    this.options = options;
    if (!this.config.embeddedUrl) {
      throw new BrowserError('INVALID_CONFIG', 'PYNODE_BROWSER_EMBEDDED_URL is required for the embedded backend');
    }
    this.baseUrl = this.config.embeddedUrl.endsWith('/') ? this.config.embeddedUrl : `${this.config.embeddedUrl}/`;
    const url = new URL(this.baseUrl);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
      throw new BrowserError('INVALID_CONFIG', 'Embedded controller URL must use loopback HTTP');
    }
    const result = await this.request('POST', '/v1/session', {
      sessionId: options.sessionId,
      taskId: options.taskId,
      allowedOrigins: options.allowedOrigins,
      navigationTimeoutMs: options.navigationTimeoutMs,
    });
    this.browserVersion = result.browserVersion || 'system-webview';
    this.nativeCapabilities = result.capabilities || {};
  }

  async createPage() {
    const result = await this.request('POST', '/v1/pages', { url: 'about:blank' });
    return { key: result.key || crypto.randomUUID(), handle: { key: result.key } };
  }

  async listPages() {
    const result = await this.request('GET', '/v1/pages');
    return result.pages.map(page => ({ key: page.key, handle: { key: page.key }, url: page.url, title: page.title }));
  }

  async navigate(page, url) {
    await this.request('POST', `/v1/pages/${page.key}/navigate`, { url });
  }

  async history(page, action) {
    await this.request('POST', `/v1/pages/${page.key}/history`, { action });
  }

  async reload(page) {
    await this.request('POST', `/v1/pages/${page.key}/reload`, {});
  }

  async metadata(page) {
    return this.request('GET', `/v1/pages/${page.key}/metadata`);
  }

  async evaluate(page, expression) {
    const result = await this.request('POST', `/v1/pages/${page.key}/evaluate`, { expression });
    return result.value;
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
    const result = await this.request('POST', `/v1/pages/${page.key}/screenshot`, options);
    return Buffer.from(result.data, 'base64');
  }

  async closePage(page) {
    await this.request('DELETE', `/v1/pages/${page.key}`);
  }

  capabilities() {
    return {
      multiplePages: false,
      screenshots: this.nativeCapabilities.screenshots !== false,
      downloads: false,
      downloadArtifacts: [],
      networkInterception: false,
      nativeWebView: true,
      takeover: true,
      ...this.nativeCapabilities,
    };
  }

  async closeSession() {
    if (this.baseUrl) await this.request('DELETE', '/v1/session').catch(() => {});
  }
}
