import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EmbeddedBackend } from '../src/backends/embedded-backend.js';
import { BrowserSessionManager } from '../src/session-manager.js';
import { testConfig } from './helpers.js';

async function startNativeController() {
  const state = { url: 'about:blank', title: '', authorization: null, closed: false };
  const server = http.createServer(async (request, response) => {
    state.authorization = request.headers.authorization;
    let body = {};
    for await (const chunk of request) {
      body = JSON.parse(Buffer.concat([Buffer.from(chunk)]).toString('utf8'));
    }
    const send = value => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (request.url === '/v1/session' && request.method === 'POST') return send({ browserVersion: 'WKWebView-test', capabilities: { screenshots: true } });
    if (request.url === '/v1/session' && request.method === 'DELETE') {
      state.closed = true;
      return send({ closed: true });
    }
    if (request.url === '/v1/pages' && request.method === 'POST') return send({ key: 'native-page' });
    if (request.url === '/v1/pages' && request.method === 'GET') return send({ pages: [{ key: 'native-page', url: state.url, title: state.title }] });
    if (request.url.endsWith('/navigate')) {
      state.url = body.url;
      state.title = 'Embedded fixture';
      return send({});
    }
    if (request.url.endsWith('/metadata')) return send({ url: state.url, title: state.title, readyState: 'complete' });
    if (request.url.endsWith('/evaluate')) {
      if (body.expression.includes('maxNodes')) return send({ value: { url: state.url, title: state.title, nodes: [{ ref: 'r2-e1', role: 'button', name: 'Native button' }], truncated: false } });
      return send({ value: { ok: true } });
    }
    if (request.url.endsWith('/screenshot')) return send({ data: Buffer.from('native-png').toString('base64') });
    return send({});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

test('embedded backend drives the native loopback control contract', async () => {
  const controller = await startNativeController();
  const config = testConfig({
    PYNODE_BROWSER_BACKEND: 'embedded',
    PYNODE_BROWSER_EMBEDDED_URL: controller.url,
    PYNODE_BROWSER_EMBEDDED_TOKEN: 'native-token',
  });
  const manager = new BrowserSessionManager(config, new EmbeddedBackend(config));
  const navigated = await manager.navigate({ url: 'https://example.com' });
  assert.equal(navigated.title, 'Embedded fixture');
  const snapshot = await manager.snapshot();
  assert.equal(snapshot.snapshot.nodes[0].name, 'Native button');
  const screenshot = await manager.screenshot();
  assert.equal(screenshot.image.toString(), 'native-png');
  assert.equal(manager.backendCapabilities().nativeWebView, true);
  assert.equal(manager.backendCapabilities().networkInterception, false);
  await manager.close();
  assert.equal(controller.state.closed, true);
  assert.equal(controller.state.authorization, 'Bearer native-token');
  await controller.close();
});
