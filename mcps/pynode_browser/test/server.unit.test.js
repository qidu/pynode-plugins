import test from 'node:test';
import assert from 'node:assert/strict';
import { startHttpServer } from '../src/server.js';
import { BrowserSessionManager } from '../src/session-manager.js';
import { FakeBackend, testConfig } from './helpers.js';

test('HTTP MCP enforces bearer auth and separate admin control auth', async () => {
  const config = testConfig({ PYNODE_BROWSER_VISIBLE: 'true' });
  const manager = new BrowserSessionManager(config, new FakeBackend());
  const running = await startHttpServer(config, manager);

  const unauthorized = await fetch(running.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(unauthorized.status, 401);

  const response = await fetch(running.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).result.tools.length, 16);

  await manager.requestTakeover({ reason: 'manual' });
  const deniedResume = await fetch(new URL('/control/resume', running.url), {
    method: 'POST',
    headers: { Authorization: 'Bearer test-token' },
  });
  assert.equal(deniedResume.status, 401);
  const resumed = await fetch(new URL('/control/resume', running.url), {
    method: 'POST',
    headers: { Authorization: 'Bearer admin-token' },
  });
  assert.equal(resumed.status, 200);
  assert.equal((await resumed.json()).controlState, 'agent');

  const closed = await fetch(running.url, { method: 'DELETE', headers: { Authorization: 'Bearer test-token' } });
  assert.equal(closed.status, 200);
  assert.equal(manager.closed, true);
  await running.close();
});
