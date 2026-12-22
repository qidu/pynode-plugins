import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConfig } from '../src/config.js';

export function testConfig(overrides = {}) {
  const id = crypto.randomUUID();
  const config = loadConfig({
    PYNODE_BROWSER_ALLOWED_ORIGINS: '*',
    PYNODE_BROWSER_TOKEN: 'test-token',
    PYNODE_BROWSER_ADMIN_TOKEN: 'admin-token',
    PYNODE_BROWSER_PROFILE_DIR: path.join(os.tmpdir(), `pynode-browser-${id}`),
    PYNODE_BROWSER_ARTIFACTS_DIR: path.join(os.tmpdir(), `pynode-browser-artifacts-${id}`),
    ...overrides,
  }, []);
  return config;
}

export async function startFixtureServer() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://fixture.local');
    if (url.pathname === '/redirect') {
      response.writeHead(302, { Location: '/second' });
      return response.end();
    }
    if (url.pathname === '/second') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      return response.end('<!doctype html><title>Second page</title><main><h1>Second page</h1><a href="/">Home</a></main>');
    }
    if (url.pathname === '/slow') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      return response.end('<!doctype html><title>Slow</title><main>Slow fixture</main><script>setTimeout(() => { const p = document.createElement("p"); p.textContent = "Loaded later"; document.body.append(p); }, 150)</script>');
    }
    if (url.pathname === '/download') {
      response.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment; filename="fixture.txt"' });
      return response.end('downloaded fixture');
    }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    return response.end(`<!doctype html>
      <title>Browser fixture</title>
      <main>
        <h1>Browser fixture</h1>
        <form onsubmit="event.preventDefault(); document.querySelector('#result').textContent = document.querySelector('#name').value + ':' + document.querySelector('#choice').value">
          <label for="name">Display name</label><input id="name" name="name" value="before">
          <label for="choice">Choice</label><select id="choice"><option value="a">Alpha</option><option value="b">Beta</option></select>
          <button id="submit" type="submit">Update result</button>
        </form>
        <p id="result">Initial result</p>
        <a href="/second">Second page</a>
        <a href="/download">Download fixture</a>
      </main>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    origin: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise(resolve => server.close(resolve));
    },
  };
}

export class FakeBackend {
  constructor() {
    this.name = 'fake';
    this.driverVersion = 'test';
    this.browserVersion = 'test-browser';
    this.alwaysVisible = false;
    this.page = { key: 'page-1' };
    this.url = 'about:blank';
    this.title = '';
  }

  async createSession(options) { this.options = options; }
  async createPage() { return { key: this.page.key, handle: this.page }; }
  async listPages() { return [{ key: this.page.key, handle: this.page, url: this.url, title: this.title }]; }
  async navigate(handle, url) { this.url = url; this.title = 'Fake page'; }
  async history() {}
  async reload() {}
  async metadata() { return { url: this.url, title: this.title, readyState: 'complete' }; }
  async snapshot(handle, options) {
    return {
      url: this.url,
      title: this.title,
      nodes: [{ ref: `${options.refPrefix}e1`, role: 'button', name: 'Fake button' }],
      truncated: false,
    };
  }
  async performAction() { return { ok: true }; }
  async wait() { return { timedOut: false }; }
  async screenshot() { return Buffer.from('png'); }
  async closePage() {}
  async closeSession() { this.closed = true; }
  capabilities() { return { multiplePages: true, screenshots: true, takeover: true }; }
}
