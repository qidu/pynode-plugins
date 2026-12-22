#!/usr/bin/env node
import { loadConfig } from './config.js';
import { startHttpServer, startStdioServer } from './server.js';

const config = loadConfig();
const running = config.transport === 'http'
  ? await startHttpServer(config)
  : await startStdioServer(config);

if (config.transport === 'http') {
  process.stdout.write(`PYNODE_BROWSER_LISTENING ${JSON.stringify({ url: running.url, taskId: config.taskId })}\n`);
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await running.close();
  process.exitCode = 0;
  if (config.transport === 'stdio') process.exit();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
if (config.transport === 'stdio') running.reader.on('close', shutdown);
