import http from 'node:http';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { BrowserSessionManager } from './session-manager.js';
import { McpApplication } from './mcp-application.js';
import { createBackend } from './backend-factory.js';

export { BrowserSessionManager } from './session-manager.js';
export { McpApplication } from './mcp-application.js';
export { createBackend } from './backend-factory.js';

function tokenMatches(actual, expected) {
  if (!expected) return false;
  const left = Buffer.from(actual || '');
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function authorized(request, token) {
  return tokenMatches(request.headers.authorization || '', `Bearer ${token}`);
}

function sendJson(response, status, value) {
  const body = value === null ? '' : JSON.stringify(value);
  response.writeHead(status, {
    ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

async function readJson(request, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function startHttpServer(config, manager = new BrowserSessionManager(config, createBackend(config))) {
  const application = new McpApplication(manager);
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname === '/mcp') {
        if (!authorized(request, config.token)) return sendJson(response, 401, { error: 'Unauthorized' });
        if (request.method === 'DELETE') {
          await manager.close();
          sendJson(response, 200, { closed: true });
          setImmediate(() => server.close());
          return;
        }
        if (request.method !== 'POST') {
          response.setHeader('Allow', 'POST, DELETE');
          return sendJson(response, 405, { error: 'Use POST /mcp for JSON-RPC or DELETE to close the session' });
        }
        const body = await readJson(request);
        const result = await application.handle(body);
        return sendJson(response, result === null ? 202 : 200, result);
      }
      if (url.pathname.startsWith('/control/')) {
        if (!config.adminToken || !authorized(request, config.adminToken)) return sendJson(response, 401, { error: 'Unauthorized' });
        if (url.pathname === '/control/status' && request.method === 'GET') return sendJson(response, 200, manager.status());
        if (url.pathname === '/control/resume' && request.method === 'POST') return sendJson(response, 200, manager.resumeAgent());
        if (url.pathname === '/control/pause' && request.method === 'POST') return sendJson(response, 200, manager.pauseAgent());
        return sendJson(response, 404, { error: 'Unknown control operation' });
      }
      return sendJson(response, 404, { error: 'Not found' });
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const endpointHost = address.address === '::1' ? '[::1]' : address.address;
  return {
    manager,
    application,
    server,
    url: `http://${endpointHost}:${address.port}/mcp`,
    async close() {
      await manager.close();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

export async function startStdioServer(config, manager = new BrowserSessionManager(config, createBackend(config)), input = process.stdin, output = process.stdout) {
  const application = new McpApplication(manager);
  const reader = readline.createInterface({ input, crlfDelay: Infinity });
  reader.on('line', line => {
    if (!line.trim()) return;
    void (async () => {
      let response;
      try {
        response = await application.handle(JSON.parse(line));
      } catch (error) {
        response = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error', data: error.message } };
      }
      if (response) output.write(`${JSON.stringify(response)}\n`);
    })();
  });
  return {
    manager,
    application,
    reader,
    async close() {
      reader.close();
      await manager.close();
    },
  };
}
