import { BrowserError } from './errors.js';

const pageProperty = {
  pageId: { type: 'string', description: 'Opaque page ID; defaults to the current page' },
};
const refProperty = {
  ref: { type: 'string', description: 'Element reference returned by browser_snapshot' },
};
const objectSchema = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

export const toolDefinitions = [
  {
    name: 'browser_capabilities',
    description: 'Return backend, browser version, visibility, control state, and supported operations',
    inputSchema: objectSchema({}),
  },
  {
    name: 'browser_navigate',
    description: 'Navigate to an allowed absolute HTTP(S) URL',
    inputSchema: objectSchema({
      url: { type: 'string', format: 'uri' },
      ...pageProperty,
      newPage: { type: 'boolean', default: false },
    }, ['url']),
  },
  {
    name: 'browser_back',
    description: 'Navigate back in page history',
    inputSchema: objectSchema(pageProperty),
  },
  {
    name: 'browser_forward',
    description: 'Navigate forward in page history',
    inputSchema: objectSchema(pageProperty),
  },
  {
    name: 'browser_reload',
    description: 'Reload the current page',
    inputSchema: objectSchema(pageProperty),
  },
  {
    name: 'browser_snapshot',
    description: 'Return a bounded role-oriented DOM snapshot with element references',
    inputSchema: objectSchema({
      ...pageProperty,
      maxNodes: { type: 'integer', minimum: 1, maximum: 2000 },
      maxDepth: { type: 'integer', minimum: 1, maximum: 100 },
      maxTextLength: { type: 'integer', minimum: 1, maximum: 5000 },
    }),
  },
  {
    name: 'browser_click',
    description: 'Click an element from the latest page revision',
    inputSchema: objectSchema({ ...pageProperty, ...refProperty }, ['ref']),
  },
  {
    name: 'browser_type',
    description: 'Replace the text in an editable element; secret values require prior approval',
    inputSchema: objectSchema({
      ...pageProperty,
      ...refProperty,
      text: { type: 'string' },
      secret: { type: 'boolean', default: false },
    }, ['ref', 'text']),
  },
  {
    name: 'browser_select',
    description: 'Select options by value or visible label',
    inputSchema: objectSchema({
      ...pageProperty,
      ...refProperty,
      values: { type: 'array', items: { type: 'string' }, minItems: 1 },
    }, ['ref', 'values']),
  },
  {
    name: 'browser_scroll',
    description: 'Scroll the page or an element into view',
    inputSchema: objectSchema({
      ...pageProperty,
      ref: { type: 'string' },
      x: { type: 'number', default: 0 },
      y: { type: 'number', default: 0 },
    }),
  },
  {
    name: 'browser_wait',
    description: 'Wait for page load, text, element visibility, or a bounded timeout',
    inputSchema: objectSchema({
      ...pageProperty,
      type: { type: 'string', enum: ['navigation', 'text', 'reference', 'timeout'] },
      text: { type: 'string' },
      ref: { type: 'string' },
      state: { type: 'string', enum: ['visible', 'hidden', 'detached'], default: 'visible' },
      timeoutMs: { type: 'integer', minimum: 1, maximum: 120000 },
    }, ['type']),
  },
  {
    name: 'browser_screenshot',
    description: 'Capture the current page as a size-bounded PNG image',
    inputSchema: objectSchema({
      ...pageProperty,
      fullPage: { type: 'boolean', default: false },
    }),
  },
  {
    name: 'browser_pages',
    description: 'List pages belonging to this browser session',
    inputSchema: objectSchema({}),
  },
  {
    name: 'browser_request_takeover',
    description: 'Pause agent actions and hand a visible browser session to the user',
    inputSchema: objectSchema({
      reason: { type: 'string', maxLength: 500 },
    }),
  },
  {
    name: 'browser_close_page',
    description: 'Close one page in the browser session',
    inputSchema: objectSchema(pageProperty),
  },
  {
    name: 'browser_close',
    description: 'Close this task browser session and its resources',
    inputSchema: objectSchema({}),
  },
];

export async function executeTool(manager, name, args = {}) {
  switch (name) {
    case 'browser_capabilities':
      await manager.ensureReady();
      return { structured: manager.backendCapabilities() };
    case 'browser_navigate':
      return { structured: await manager.navigate(args) };
    case 'browser_back':
      return { structured: await manager.history({ ...args, action: 'back' }) };
    case 'browser_forward':
      return { structured: await manager.history({ ...args, action: 'forward' }) };
    case 'browser_reload':
      return { structured: await manager.history({ ...args, action: 'reload' }) };
    case 'browser_snapshot':
      return { structured: await manager.snapshot(args) };
    case 'browser_click':
      return { structured: await manager.performAction({ ...args, type: 'click' }) };
    case 'browser_type':
      return { structured: await manager.performAction({ ...args, type: 'type' }) };
    case 'browser_select':
      return { structured: await manager.performAction({ ...args, type: 'select' }) };
    case 'browser_scroll':
      return { structured: await manager.performAction({ ...args, type: 'scroll' }) };
    case 'browser_wait':
      return { structured: await manager.wait(args) };
    case 'browser_screenshot':
      return manager.screenshot(args);
    case 'browser_pages':
      return { structured: await manager.listPages() };
    case 'browser_request_takeover':
      return { structured: await manager.requestTakeover(args) };
    case 'browser_close_page':
      return { structured: await manager.closePage(args) };
    case 'browser_close':
      return { structured: await manager.close() };
    default:
      throw new BrowserError('UNKNOWN_TOOL', `Unknown browser tool: ${name}`);
  }
}
