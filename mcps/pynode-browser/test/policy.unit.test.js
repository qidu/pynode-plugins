import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { assertNavigationAllowed, originMatches, sanitizeUrl } from '../src/policy.js';

test('origin policy denies navigation by default', () => {
  assert.throws(() => assertNavigationAllowed('https://example.com', []), error => error.code === 'NAVIGATION_DENIED');
  assert.throws(() => assertNavigationAllowed('file:///tmp/test', ['*']), error => error.code === 'NAVIGATION_DENIED');
  assert.throws(() => assertNavigationAllowed('https://user:pass@example.com', ['*']), error => error.code === 'NAVIGATION_DENIED');
});

test('origin policy supports exact origins and wildcard hosts', () => {
  assert.equal(assertNavigationAllowed('https://example.com/path', ['https://example.com']).origin, 'https://example.com');
  assert.equal(originMatches('*.example.com', new URL('https://docs.example.com')), true);
  assert.equal(originMatches('*.example.com', new URL('https://example.com')), false);
  assert.equal(originMatches('https://example.com', new URL('https://example.com.evil.test')), false);
  assert.equal(sanitizeUrl('https://user:pass@example.com/path?token=secret#fragment'), 'https://example.com/path');
});

test('HTTP transport requires a token and loopback host', () => {
  assert.throws(() => loadConfig({ PYNODE_BROWSER_TRANSPORT: 'http' }, []), error => error.code === 'INVALID_CONFIG');
  assert.throws(() => loadConfig({ PYNODE_BROWSER_TRANSPORT: 'http', PYNODE_BROWSER_TOKEN: 'x', PYNODE_BROWSER_HOST: '0.0.0.0' }, []), error => error.code === 'INVALID_CONFIG');
});
