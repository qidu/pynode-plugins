import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { BrowserError } from './errors.js';

function booleanValue(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(String(value).toLowerCase());
}

function numberValue(value, fallback, { min, max }) {
  const parsed = value === undefined || value === '' ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new BrowserError('INVALID_CONFIG', `Expected an integer from ${min} to ${max}, got: ${value}`);
  }
  return parsed;
}

export function loadConfig(env = process.env, argv = process.argv.slice(2)) {
  const transport = argv.includes('--transport')
    ? argv[argv.indexOf('--transport') + 1]
    : env.PYNODE_BROWSER_TRANSPORT || 'stdio';
  if (!['stdio', 'http'].includes(transport)) {
    throw new BrowserError('INVALID_CONFIG', `Unsupported transport: ${transport}`);
  }

  const backend = env.PYNODE_BROWSER_BACKEND || 'playwright';
  if (!['playwright', 'embedded', 'chrome-cdp'].includes(backend)) {
    throw new BrowserError('INVALID_CONFIG', `Unsupported browser backend: ${backend}`);
  }

  const host = env.PYNODE_BROWSER_HOST || '127.0.0.1';
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new BrowserError('INVALID_CONFIG', 'Browser MCP HTTP transport must bind to loopback');
  }
  if (transport === 'http' && !env.PYNODE_BROWSER_TOKEN) {
    throw new BrowserError('INVALID_CONFIG', 'PYNODE_BROWSER_TOKEN is required for HTTP transport');
  }

  const allowedOrigins = (env.PYNODE_BROWSER_ALLOWED_ORIGINS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);

  return {
    transport,
    backend,
    host,
    port: numberValue(env.PYNODE_BROWSER_PORT, 0, { min: 0, max: 65535 }),
    token: env.PYNODE_BROWSER_TOKEN || '',
    adminToken: env.PYNODE_BROWSER_ADMIN_TOKEN || '',
    taskId: env.PYNODE_BROWSER_TASK_ID || crypto.randomUUID(),
    visible: booleanValue(env.PYNODE_BROWSER_VISIBLE, false),
    allowedOrigins,
    allowDownloads: booleanValue(env.PYNODE_BROWSER_ALLOW_DOWNLOADS, false),
    allowPersistentProfile: booleanValue(env.PYNODE_BROWSER_ALLOW_PERSISTENT_PROFILE, false),
    allowSensitiveActions: booleanValue(env.PYNODE_BROWSER_ALLOW_SENSITIVE_ACTIONS, false),
    maxPages: numberValue(env.PYNODE_BROWSER_MAX_PAGES, 5, { min: 1, max: 50 }),
    navigationTimeoutMs: numberValue(env.PYNODE_BROWSER_NAVIGATION_TIMEOUT_MS, 30000, { min: 100, max: 120000 }),
    maxSnapshotNodes: numberValue(env.PYNODE_BROWSER_MAX_SNAPSHOT_NODES, 250, { min: 1, max: 2000 }),
    maxSnapshotDepth: numberValue(env.PYNODE_BROWSER_MAX_SNAPSHOT_DEPTH, 30, { min: 1, max: 100 }),
    maxSnapshotTextLength: numberValue(env.PYNODE_BROWSER_MAX_SNAPSHOT_TEXT_LENGTH, 160, { min: 1, max: 5000 }),
    maxScreenshotBytes: numberValue(env.PYNODE_BROWSER_MAX_SCREENSHOT_BYTES, 5 * 1024 * 1024, { min: 1024, max: 20 * 1024 * 1024 }),
    profileDir: env.PYNODE_BROWSER_PROFILE_DIR
      ? path.resolve(env.PYNODE_BROWSER_PROFILE_DIR)
      : path.join(os.tmpdir(), `pynode-browser-${crypto.randomUUID()}`),
    artifactsDir: path.resolve(env.PYNODE_BROWSER_ARTIFACTS_DIR || path.join(os.tmpdir(), `pynode-browser-artifacts-${crypto.randomUUID()}`)),
    chromePath: env.PYNODE_BROWSER_CHROME_PATH || '',
    embeddedUrl: env.PYNODE_BROWSER_EMBEDDED_URL || '',
    embeddedToken: env.PYNODE_BROWSER_EMBEDDED_TOKEN || '',
  };
}
