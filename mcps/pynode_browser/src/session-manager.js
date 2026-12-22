import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { BrowserError, asBrowserError, requireCondition } from './errors.js';
import { assertNavigationAllowed, sanitizeUrl } from './policy.js';

export class BrowserSessionManager {
  constructor(config, backend) {
    this.config = config;
    this.backend = backend;
    this.sessionId = crypto.randomUUID();
    this.pages = new Map();
    this.currentPageId = null;
    this.controlState = 'agent';
    this.takeoverReason = null;
    this.initialized = false;
    this.closed = false;
    this.events = [];
  }

  async initialize() {
    if (this.initialized) return;
    try {
      await this.backend.createSession({
        sessionId: this.sessionId,
        taskId: this.config.taskId,
        visible: this.config.visible,
        profileDir: this.config.profileDir,
        artifactsDir: this.config.artifactsDir,
        allowDownloads: this.config.allowDownloads,
        allowPersistentProfile: this.config.allowPersistentProfile,
        allowedOrigins: this.config.allowedOrigins,
        maxPages: this.config.maxPages,
        navigationTimeoutMs: this.config.navigationTimeoutMs,
      });
      this.initialized = true;
      this.record('session_ready', { backend: this.backend.name });
    } catch (error) {
      await this.backend.closeSession().catch(() => {});
      this.closed = true;
      throw asBrowserError(error, 'SESSION_START_FAILED');
    }
  }

  record(type, details = {}) {
    this.events.push({
      type,
      timestamp: new Date().toISOString(),
      sessionId: this.sessionId,
      details,
    });
    if (this.events.length > 200) this.events.splice(0, this.events.length - 200);
  }

  async ensureReady() {
    if (this.closed) throw new BrowserError('SESSION_CLOSED', 'Browser session is closed');
    await this.initialize();
  }

  ensureAgentControl() {
    if (this.controlState === 'user') {
      throw new BrowserError('USER_CONTROL_ACTIVE', 'The user currently controls the browser', {
        reason: this.takeoverReason,
      });
    }
    if (this.controlState === 'paused') {
      throw new BrowserError('APPROVAL_REQUIRED', 'Browser actions are paused');
    }
  }

  backendCapabilities() {
    return {
      backend: this.backend.name,
      browserVersion: this.backend.browserVersion || 'unknown',
      driverVersion: this.backend.driverVersion || 'unknown',
      visible: this.backend.alwaysVisible || this.config.visible,
      controlState: this.controlState,
      takeoverReason: this.takeoverReason,
      sessionId: this.sessionId,
      taskId: this.config.taskId,
      allowedOrigins: this.config.allowedOrigins,
      networkPolicy: this.backend.name === 'embedded' ? 'navigation-only' : 'requests-and-navigation',
      ...this.backend.capabilities(),
    };
  }

  async syncPages() {
    const nativePages = await this.backend.listPages();
    const present = new Set();
    for (const nativePage of nativePages) {
      present.add(nativePage.key);
      if (![...this.pages.values()].some(page => page.key === nativePage.key)) {
        if (this.pages.size >= this.config.maxPages) {
          await this.backend.closePage(nativePage.handle).catch(() => {});
          continue;
        }
        const id = crypto.randomUUID();
        this.pages.set(id, {
          id,
          key: nativePage.key,
          handle: nativePage.handle,
          revision: 1,
          refs: new Map(),
          url: nativePage.url || 'about:blank',
          title: nativePage.title || '',
        });
        if (!this.currentPageId) this.currentPageId = id;
        this.record('page_created', { pageId: id });
      }
    }
    for (const [id, page] of this.pages) {
      if (!present.has(page.key)) {
        this.pages.delete(id);
        if (this.currentPageId === id) this.currentPageId = null;
      }
    }
    if (!this.currentPageId && this.pages.size > 0) {
      this.currentPageId = this.pages.keys().next().value;
    }
  }

  async createPage() {
    await this.syncPages();
    if (this.pages.size >= this.config.maxPages) {
      throw new BrowserError('PAGE_LIMIT_REACHED', `Browser session is limited to ${this.config.maxPages} pages`);
    }
    const created = await this.backend.createPage();
    const id = crypto.randomUUID();
    this.pages.set(id, {
      id,
      key: created.key,
      handle: created.handle,
      revision: 1,
      refs: new Map(),
      url: 'about:blank',
      title: '',
    });
    this.currentPageId = id;
    this.record('page_created', { pageId: id });
    return this.pages.get(id);
  }

  getPage(pageId = undefined) {
    const id = pageId || this.currentPageId;
    const page = id ? this.pages.get(id) : null;
    if (!page) throw new BrowserError('PAGE_NOT_FOUND', 'No active browser page');
    return page;
  }

  async updatePageInfo(page) {
    const info = await this.backend.metadata(page.handle);
    page.url = info.url;
    page.title = info.title;
    return info;
  }

  bumpRevision(page) {
    page.revision += 1;
    for (const [ref, revision] of page.refs) {
      if (revision < page.revision - 5) page.refs.delete(ref);
    }
  }

  publicPage(page) {
    return {
      sessionId: this.sessionId,
      pageId: page.id,
      revision: page.revision,
      url: page.url,
      title: page.title,
    };
  }

  async navigate({ url, pageId, newPage = false }) {
    await this.ensureReady();
    this.ensureAgentControl();
    const target = assertNavigationAllowed(url, this.config.allowedOrigins);
    const page = newPage || this.pages.size === 0 ? await this.createPage() : this.getPage(pageId);
    this.record('navigation_started', { pageId: page.id, origin: target.origin });
    try {
      await this.backend.navigate(page.handle, target.toString());
      const info = await this.updatePageInfo(page);
      assertNavigationAllowed(info.url, this.config.allowedOrigins);
      this.bumpRevision(page);
      this.record('navigation_completed', { pageId: page.id, origin: new URL(info.url).origin });
      return this.publicPage(page);
    } catch (error) {
      const browserError = asBrowserError(error, 'NAVIGATION_FAILED');
      this.record('navigation_failed', { pageId: page.id, code: browserError.code });
      throw browserError;
    }
  }

  async history({ action, pageId }) {
    await this.ensureReady();
    this.ensureAgentControl();
    if (!['back', 'forward', 'reload'].includes(action)) {
      throw new BrowserError('INVALID_ARGUMENT', `Unsupported history action: ${action}`);
    }
    const page = this.getPage(pageId);
    if (action === 'reload') await this.backend.reload(page.handle);
    else await this.backend.history(page.handle, action);
    await this.updatePageInfo(page);
    assertNavigationAllowed(page.url, this.config.allowedOrigins);
    this.bumpRevision(page);
    return this.publicPage(page);
  }

  async snapshot({ pageId, maxNodes, maxDepth, maxTextLength } = {}) {
    await this.ensureReady();
    this.ensureAgentControl();
    await this.syncPages();
    const page = this.getPage(pageId);
    const result = await this.backend.snapshot(page.handle, {
      maxNodes: Math.min(maxNodes || this.config.maxSnapshotNodes, this.config.maxSnapshotNodes),
      maxDepth: Math.min(maxDepth || this.config.maxSnapshotDepth, this.config.maxSnapshotDepth),
      maxTextLength: Math.min(maxTextLength || this.config.maxSnapshotTextLength, this.config.maxSnapshotTextLength),
      refPrefix: `r${page.revision}-`,
    });
    page.url = result.url;
    page.title = result.title;
    for (const node of result.nodes) {
      if (node.ref) page.refs.set(node.ref, page.revision);
    }
    return {
      ...this.publicPage(page),
      snapshot: {
        nodes: result.nodes,
        truncated: result.truncated,
      },
    };
  }

  async performAction(action) {
    await this.ensureReady();
    this.ensureAgentControl();
    const page = this.getPage(action.pageId);
    const referenceRevision = page.refs.get(action.ref);
    if (!referenceRevision) throw new BrowserError('ELEMENT_NOT_FOUND', `Unknown element reference: ${action.ref}`);
    if (referenceRevision !== page.revision) {
      throw new BrowserError('STALE_REFERENCE', `Element reference belongs to an older page revision: ${action.ref}`);
    }
    if (action.secret && !this.config.allowSensitiveActions) {
      throw new BrowserError('APPROVAL_REQUIRED', 'Typing secret values requires explicit approval');
    }
    const result = await this.backend.performAction(page.handle, action);
    if (result?.ok === false) throw new BrowserError(result.code || 'ACTION_FAILED', result.message || 'Browser action failed');
    await this.updatePageInfo(page);
    this.bumpRevision(page);
    this.record('action_completed', { pageId: page.id, type: action.type });
    return {
      ...this.publicPage(page),
      result: result || { ok: true },
    };
  }

  async wait(condition) {
    await this.ensureReady();
    this.ensureAgentControl();
    const page = this.getPage(condition.pageId);
    const timeoutMs = Math.min(condition.timeoutMs || this.config.navigationTimeoutMs, this.config.navigationTimeoutMs);
    if (condition.type === 'timeout') {
      await delay(timeoutMs);
      return { ...this.publicPage(page), timedOut: true };
    }
    const result = await this.backend.wait(page.handle, condition, timeoutMs);
    await this.updatePageInfo(page);
    this.bumpRevision(page);
    return { ...this.publicPage(page), ...(result || { timedOut: false }) };
  }

  async screenshot({ pageId, fullPage = false } = {}) {
    await this.ensureReady();
    this.ensureAgentControl();
    const page = this.getPage(pageId);
    const image = await this.backend.screenshot(page.handle, { fullPage });
    const buffer = Buffer.isBuffer(image) ? image : Buffer.from(image);
    if (buffer.length > this.config.maxScreenshotBytes) {
      throw new BrowserError('ARTIFACT_TOO_LARGE', `Screenshot exceeds ${this.config.maxScreenshotBytes} bytes`);
    }
    return {
      metadata: {
        ...this.publicPage(page),
        mimeType: 'image/png',
        bytes: buffer.length,
      },
      image: buffer,
    };
  }

  async listPages() {
    await this.ensureReady();
    await this.syncPages();
    for (const page of this.pages.values()) await this.updatePageInfo(page);
    return {
      sessionId: this.sessionId,
      currentPageId: this.currentPageId,
      pages: [...this.pages.values()].map(page => this.publicPage(page)),
    };
  }

  async closePage({ pageId } = {}) {
    await this.ensureReady();
    this.ensureAgentControl();
    const page = this.getPage(pageId);
    await this.backend.closePage(page.handle);
    this.pages.delete(page.id);
    if (this.currentPageId === page.id) this.currentPageId = this.pages.keys().next().value || null;
    this.record('page_closed', { pageId: page.id });
    return { closed: true, pageId: page.id, currentPageId: this.currentPageId };
  }

  async requestTakeover({ reason }) {
    await this.ensureReady();
    if (!this.backend.alwaysVisible && !this.config.visible) {
      throw new BrowserError('UNSUPPORTED_CAPABILITY', 'User takeover requires a visible browser');
    }
    this.controlState = 'user';
    this.takeoverReason = reason || 'User requested browser control';
    for (const page of this.pages.values()) this.bumpRevision(page);
    this.record('user_takeover', { reason: this.takeoverReason });
    return {
      sessionId: this.sessionId,
      controlState: this.controlState,
      reason: this.takeoverReason,
    };
  }

  resumeAgent() {
    if (this.closed) throw new BrowserError('SESSION_CLOSED', 'Browser session is closed');
    this.controlState = 'agent';
    this.takeoverReason = null;
    for (const page of this.pages.values()) this.bumpRevision(page);
    this.record('agent_resumed');
    return { sessionId: this.sessionId, controlState: this.controlState };
  }

  pauseAgent() {
    if (this.closed) throw new BrowserError('SESSION_CLOSED', 'Browser session is closed');
    this.controlState = 'paused';
    this.record('agent_paused');
    return { sessionId: this.sessionId, controlState: this.controlState };
  }

  status() {
    return {
      sessionId: this.sessionId,
      taskId: this.config.taskId,
      closed: this.closed,
      controlState: this.controlState,
      takeoverReason: this.takeoverReason,
      pageCount: this.pages.size,
      currentPageId: this.currentPageId,
      events: this.events.slice(-50),
    };
  }

  async close() {
    if (this.closed) return { closed: true, sessionId: this.sessionId };
    this.closed = true;
    this.controlState = 'paused';
    try {
      if (this.initialized) await this.backend.closeSession();
      this.record('session_closed');
      return { closed: true, sessionId: this.sessionId };
    } catch (error) {
      throw asBrowserError(error, 'SESSION_CLOSE_FAILED');
    } finally {
      this.pages.clear();
      this.currentPageId = null;
    }
  }
}
