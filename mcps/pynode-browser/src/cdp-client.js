import { BrowserError } from './errors.js';

export class CdpClient {
  constructor(url, { timeoutMs = 30000 } = {}) {
    this.url = url;
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  async connect() {
    if (this.socket) return;
    this.socket = new WebSocket(this.url);
    this.socket.addEventListener('message', event => {
      this.receive(event.data).catch(() => {});
    });
    this.socket.addEventListener('close', () => {
      this.closed = true;
      this.rejectPending(new BrowserError('CDP_DISCONNECTED', 'Chrome DevTools WebSocket closed'));
    });
    this.socket.addEventListener('error', () => {
      this.rejectPending(new BrowserError('CDP_DISCONNECTED', 'Chrome DevTools WebSocket failed'));
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new BrowserError('CDP_CONNECT_TIMEOUT', 'Timed out connecting to Chrome DevTools')), this.timeoutMs);
      this.socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      this.socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new BrowserError('CDP_CONNECT_FAILED', 'Failed to connect to Chrome DevTools'));
      }, { once: true });
    });
  }

  async receive(data) {
    let text;
    if (typeof data === 'string') text = data;
    else if (data instanceof ArrayBuffer) text = Buffer.from(data).toString('utf8');
    else if (ArrayBuffer.isView(data)) text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
    else if (data?.arrayBuffer) text = Buffer.from(await data.arrayBuffer()).toString('utf8');
    else text = String(data);
    const message = JSON.parse(text);
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(new BrowserError('CDP_ERROR', `${message.error.message}${message.error.data ? `: ${message.error.data}` : ''}`, message.error));
      } else {
        pending.resolve(message.result || {});
      }
      return;
    }
    if (message.method) {
      for (const listener of this.listeners.get(message.method) || []) {
        await listener(message.params || {}, message.sessionId);
      }
    }
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(listener);
    return () => this.listeners.get(method)?.delete(listener);
  }

  async send(method, params = {}, sessionId = undefined) {
    if (this.closed || !this.socket) throw new BrowserError('CDP_DISCONNECTED', 'Chrome DevTools connection is closed');
    const id = ++this.nextId;
    const payload = { id, method, params, ...(sessionId ? { sessionId } : {}) };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BrowserError('CDP_TIMEOUT', `CDP method timed out: ${method}`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify(payload));
    });
  }

  rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  async close() {
    if (!this.socket || this.closed) return;
    this.closed = true;
    this.socket.close();
    this.rejectPending(new BrowserError('CDP_DISCONNECTED', 'Chrome DevTools connection closed'));
  }
}
