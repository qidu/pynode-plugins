import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createBackend } from '../src/backend-factory.js';
import { BrowserSessionManager } from '../src/session-manager.js';
import { startFixtureServer, testConfig } from './helpers.js';

for (const backendName of ['playwright', 'chrome-cdp']) {
  test(`${backendName}: real browser navigation, actions, stale refs, screenshots, and policy`, { timeout: 120000 }, async () => {
    const fixture = await startFixtureServer();
    const config = testConfig({
      PYNODE_BROWSER_BACKEND: backendName,
      PYNODE_BROWSER_ALLOWED_ORIGINS: fixture.origin,
      PYNODE_BROWSER_CHROME_PATH: chromium.executablePath(),
    });
    const manager = new BrowserSessionManager(config, createBackend(config));
    try {
      const first = await manager.navigate({ url: `${fixture.origin}/` });
      assert.equal(first.title, 'Browser fixture');
      const snapshot = await manager.snapshot();
      const input = snapshot.snapshot.nodes.find(node => node.name === 'Display name');
      const select = snapshot.snapshot.nodes.find(node => node.role === 'combobox');
      const button = snapshot.snapshot.nodes.find(node => node.name === 'Update result');
      assert.ok(input?.ref);
      assert.ok(select?.ref);
      assert.ok(button?.ref);

      await manager.performAction({ type: 'type', ref: input.ref, text: 'agent' });
      const afterType = await manager.snapshot();
      const selectRef = afterType.snapshot.nodes.find(node => node.role === 'combobox').ref;
      await manager.performAction({ type: 'select', ref: selectRef, values: ['b'] });
      const afterSelect = await manager.snapshot();
      const buttonRef = afterSelect.snapshot.nodes.find(node => node.name === 'Update result').ref;
      await manager.performAction({ type: 'click', ref: buttonRef });
      await manager.wait({ type: 'text', text: 'agent:b', timeoutMs: 5000 });

      const screenshot = await manager.screenshot();
      assert.ok(screenshot.image.length > 100);
      assert.equal(screenshot.metadata.mimeType, 'image/png');

      const beforeStale = await manager.snapshot();
      const staleRef = beforeStale.snapshot.nodes.find(node => node.name === 'Second page').ref;
      const second = await manager.navigate({ url: `${fixture.origin}/second` });
      assert.equal(second.title, 'Second page');
      await assert.rejects(manager.performAction({ type: 'click', ref: staleRef }), error => error.code === 'STALE_REFERENCE');
      const back = await manager.history({ action: 'back' });
      assert.equal(back.title, 'Browser fixture');

      await manager.navigate({ url: `${fixture.origin}/redirect` });
      assert.equal(manager.getPage().title, 'Second page');
      await manager.navigate({ url: `${fixture.origin}/slow` });
      await manager.wait({ type: 'text', text: 'Loaded later', timeoutMs: 5000 });
      await assert.rejects(manager.navigate({ url: 'https://example.com/' }), error => error.code === 'NAVIGATION_DENIED');

      const pages = await manager.listPages();
      assert.ok(pages.pages.length >= 1);
      assert.equal(pages.pages[0].sessionId, manager.sessionId);
      const capabilities = manager.backendCapabilities();
      assert.equal(capabilities.screenshots, true);
      assert.equal(capabilities.networkInterception, true);
      assert.ok(capabilities.browserVersion.length > 0);
    } finally {
      await manager.close();
      await fixture.close();
    }
  });
}
