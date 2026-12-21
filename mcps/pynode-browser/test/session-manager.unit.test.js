import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserSessionManager } from '../src/session-manager.js';
import { FakeBackend, testConfig } from './helpers.js';

test('session rejects stale element references after navigation', async () => {
  const manager = new BrowserSessionManager(testConfig(), new FakeBackend());
  await manager.navigate({ url: 'https://example.com' });
  const snapshot = await manager.snapshot();
  const ref = snapshot.snapshot.nodes[0].ref;
  await manager.navigate({ url: 'https://example.com/second' });
  await assert.rejects(manager.performAction({ type: 'click', ref }), error => error.code === 'STALE_REFERENCE');
  await manager.close();
});

test('takeover blocks agent actions and resume advances revision', async () => {
  const manager = new BrowserSessionManager(testConfig({ PYNODE_BROWSER_VISIBLE: 'true' }), new FakeBackend());
  await manager.navigate({ url: 'https://example.com' });
  const before = await manager.snapshot();
  await manager.requestTakeover({ reason: 'Manual login' });
  await assert.rejects(manager.snapshot(), error => error.code === 'USER_CONTROL_ACTIVE');
  const resumed = manager.resumeAgent();
  assert.equal(resumed.controlState, 'agent');
  const after = await manager.snapshot();
  assert.ok(after.revision > before.revision);
  await manager.close();
});

test('secret typing requires explicit approval', async () => {
  const manager = new BrowserSessionManager(testConfig(), new FakeBackend());
  await manager.navigate({ url: 'https://example.com' });
  const snapshot = await manager.snapshot();
  await assert.rejects(manager.performAction({ type: 'type', ref: snapshot.snapshot.nodes[0].ref, text: 'secret', secret: true }), error => error.code === 'APPROVAL_REQUIRED');
  await manager.close();
});
