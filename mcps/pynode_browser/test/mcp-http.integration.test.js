import test from 'node:test';
import assert from 'node:assert/strict';
import { startHttpServer } from '../src/server.js';
import { startFixtureServer, testConfig } from './helpers.js';

async function rpc(url, method, params = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer test-token',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

test('real HTTP MCP client can discover and drive a browser', { timeout: 120000 }, async () => {
  const fixture = await startFixtureServer();
  const config = testConfig({ PYNODE_BROWSER_ALLOWED_ORIGINS: fixture.origin });
  const running = await startHttpServer(config);
  try {
    const initialized = await rpc(running.url, 'initialize', { protocolVersion: '2025-03-26' });
    assert.equal(initialized.result.serverInfo.name, 'pynode_browser');
    const listed = await rpc(running.url, 'tools/list');
    assert.equal(listed.result.tools.length, 16);
    const navigated = await rpc(running.url, 'tools/call', {
      name: 'browser_navigate',
      arguments: { url: fixture.origin },
    });
    assert.equal(navigated.result.structuredContent.title, 'Browser fixture');
    const snapshot = await rpc(running.url, 'tools/call', {
      name: 'browser_snapshot',
      arguments: {},
    });
    assert.ok(snapshot.result.structuredContent.snapshot.nodes.some(node => node.ref));
    const closed = await fetch(running.url, { method: 'DELETE', headers: { Authorization: 'Bearer test-token' } });
    assert.equal(closed.status, 200);
  } finally {
    await running.close();
    await fixture.close();
  }
});
