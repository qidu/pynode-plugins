import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { startStdioServer } from '../src/server.js';
import { BrowserSessionManager } from '../src/session-manager.js';
import { FakeBackend, testConfig } from './helpers.js';

test('stdio transport exchanges one JSON-RPC message per line', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const config = testConfig();
  const running = await startStdioServer(config, new BrowserSessionManager(config, new FakeBackend()), input, output);
  const responsePromise = new Promise(resolve => {
    let body = '';
    output.on('data', chunk => {
      body += chunk.toString();
      if (body.includes('\n')) resolve(JSON.parse(body.trim()));
    });
  });
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  const response = await responsePromise;
  assert.equal(response.id, 1);
  assert.equal(response.result.serverInfo.name, 'pynode-browser');
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  await running.close();
});
