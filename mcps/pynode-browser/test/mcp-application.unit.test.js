import test from 'node:test';
import assert from 'node:assert/strict';
import { McpApplication } from '../src/mcp-application.js';
import { BrowserSessionManager } from '../src/session-manager.js';
import { FakeBackend, testConfig } from './helpers.js';

function application() {
  return new McpApplication(new BrowserSessionManager(testConfig(), new FakeBackend()));
}

test('MCP initialize and tools/list expose the browser contract', async () => {
  const app = application();
  const initialized = await app.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(initialized.result.protocolVersion, '2025-03-26');
  assert.equal(initialized.result.serverInfo.name, 'pynode-browser');
  const listed = await app.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const names = listed.result.tools.map(tool => tool.name);
  assert.ok(names.includes('browser_navigate'));
  assert.ok(names.includes('browser_snapshot'));
  assert.ok(names.includes('browser_request_takeover'));
  assert.equal(names.length, 16);
});

test('MCP tool errors retain stable structured error codes', async () => {
  const app = application();
  const response = await app.handle({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'browser_navigate', arguments: { url: 'file:///tmp/example' } },
  });
  assert.equal(response.result.isError, true);
  assert.equal(response.result.structuredContent.error.code, 'NAVIGATION_DENIED');
});

test('notifications produce no response', async () => {
  const app = application();
  const response = await app.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(response, null);
});
