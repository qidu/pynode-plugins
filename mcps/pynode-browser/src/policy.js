import { BrowserError } from './errors.js';

export function parseHttpUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new BrowserError('NAVIGATION_DENIED', `Invalid absolute URL: ${value}`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new BrowserError('NAVIGATION_DENIED', `Only credential-free HTTP(S) URLs are allowed: ${value}`);
  }
  return url;
}

export function originMatches(pattern, url) {
  if (pattern === '*') return true;
  const target = url.origin.toLowerCase();
  if (pattern.toLowerCase() === target) return true;
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1).toLowerCase();
    return url.hostname.toLowerCase().endsWith(suffix) && url.hostname.length > suffix.length;
  }
  return false;
}

export function assertNavigationAllowed(value, allowedOrigins) {
  const url = value instanceof URL ? value : parseHttpUrl(value);
  if (allowedOrigins.length === 0) {
    throw new BrowserError('NAVIGATION_DENIED', 'No browser origins are allowed', { origin: url.origin });
  }
  if (!allowedOrigins.some(pattern => originMatches(pattern, url))) {
    throw new BrowserError('NAVIGATION_DENIED', `Origin is not allowed: ${url.origin}`, { origin: url.origin });
  }
  return url;
}

export function sanitizeUrl(value) {
  const url = new URL(value);
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function redactMetadataValue(key, value) {
  if (/token|secret|password|authorization|cookie|credential/i.test(key)) return '[redacted]';
  if (typeof value === 'string' && value.length > 500) return `${value.slice(0, 500)}…`;
  return value;
}
