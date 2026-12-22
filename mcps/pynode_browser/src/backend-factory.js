import { PlaywrightBackend } from './backends/playwright-backend.js';
import { ChromeCdpBackend } from './backends/chrome-cdp-backend.js';
import { EmbeddedBackend } from './backends/embedded-backend.js';
import { BrowserError } from './errors.js';

export function createBackend(config) {
  if (config.backend === 'playwright') return new PlaywrightBackend(config);
  if (config.backend === 'chrome-cdp') return new ChromeCdpBackend(config);
  if (config.backend === 'embedded') return new EmbeddedBackend(config);
  throw new BrowserError('INVALID_CONFIG', `Unsupported backend: ${config.backend}`);
}
