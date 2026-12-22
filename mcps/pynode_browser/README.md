# PyNode Browser MCP

A Node.js MCP server that gives agents website navigation and interaction through three interchangeable backends:

- **Playwright** — the default, using a pinned Playwright/Chromium pair.
- **Chrome CDP** — direct control of a dedicated Chrome/Chromium process.
- **Embedded WebView** — an adapter for a PyNode native Tauri WebView controller.

The server provides bounded page snapshots, revisioned element references, navigation policy, screenshots, downloads, and user takeover/resume controls. Node.js 22 or newer is required.

## Install

```bash
cd ../pynode-plugins/mcps/pynode_browser
npm install
npx playwright install chromium
```

Run the tests:

```bash
npm test
```

## Start an HTTP MCP server

```bash
PYNODE_BROWSER_TOKEN=task-token \
PYNODE_BROWSER_ADMIN_TOKEN=admin-token \
PYNODE_BROWSER_ALLOWED_ORIGINS='https://example.com' \
npm run start:http
```

Startup prints the assigned endpoint:

```text
PYNODE_BROWSER_LISTENING {"url":"http://127.0.0.1:PORT/mcp","taskId":"..."}
```

The server is an MCP API, not a web dashboard. To use a fixed port, add `PYNODE_BROWSER_PORT=8789`.

By default, Playwright runs headless. To watch its browser window:

```bash
PYNODE_BROWSER_VISIBLE=true \
PYNODE_BROWSER_TOKEN=task-token \
PYNODE_BROWSER_ADMIN_TOKEN=admin-token \
PYNODE_BROWSER_ALLOWED_ORIGINS='https://example.com' \
npm run start:http
```

Navigation is denied when `PYNODE_BROWSER_ALLOWED_ORIGINS` is empty. Use a comma-separated list of exact origins or wildcard hostnames:

```bash
PYNODE_BROWSER_ALLOWED_ORIGINS='https://example.com,https://*.example.org,http://127.0.0.1:3000'
```

Use `*` only when every origin is intentionally allowed.

## Use from PyNode

In **Settings → Shared Skills & MCP**, add:

```text
Name: pynode_browser
Type: http
URL: <the /mcp URL from startup output>
Header: Authorization: Bearer task-token
```

Enable `pynode_browser` in the desired agent profile. Update the URL if the server restarts on a different port.

The agent can then discover tools such as `browser_navigate`, `browser_snapshot`, `browser_click`, and `browser_screenshot`.

## Call the MCP API with curl

Set the values from your launch:

```bash
export MCP_URL='http://127.0.0.1:PORT/mcp'
export MCP_TOKEN='task-token'
```

### Initialize

```bash
curl -s "$MCP_URL" \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}'
```

### List tools

```bash
curl -s "$MCP_URL" \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
```

### Navigate to a page

```bash
curl -s "$MCP_URL" \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"browser_navigate","arguments":{"url":"https://example.com"}}}'
```

### Read a snapshot

```bash
curl -s "$MCP_URL" \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"browser_snapshot","arguments":{}}}'
```

`structuredContent.snapshot.nodes` contains roles, names, bounds, and element references such as `r2-e1`.

### Click an element

Replace the example reference with one returned by your snapshot:

```bash
curl -s "$MCP_URL" \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"browser_click","arguments":{"ref":"r2-e1"}}}'
```

Take another snapshot after each navigation or action. References from an older page revision return `STALE_REFERENCE`.

### Type into an input

```bash
curl -s "$MCP_URL" \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"browser_type","arguments":{"ref":"r2-e1","text":"Example text"}}}'
```

Typing a value marked `"secret": true` requires the server to be started with `PYNODE_BROWSER_ALLOW_SENSITIVE_ACTIONS=true`.

### Wait for page content

```bash
curl -s "$MCP_URL" \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"browser_wait","arguments":{"type":"text","text":"Example Domain","timeoutMs":5000}}}'
```

### Capture a screenshot

```bash
curl -s "$MCP_URL" \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"browser_screenshot","arguments":{"fullPage":true}}}'
```

The MCP result contains PNG image content and size metadata.

## Close and control the server

Close the current browser session through MCP:

```bash
curl -s "$MCP_URL" \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"browser_close","arguments":{}}}'
```

Stop the HTTP listener:

```bash
curl -X DELETE "$MCP_URL" -H "Authorization: Bearer $MCP_TOKEN"
```

After `browser_request_takeover`, agent actions fail with `USER_CONTROL_ACTIVE`. Resume with the separate admin token:

```bash
curl -X POST "${MCP_URL%/mcp}/control/resume" \
  -H 'Authorization: Bearer admin-token'
```

Pause agent actions:

```bash
curl -X POST "${MCP_URL%/mcp}/control/pause" \
  -H 'Authorization: Bearer admin-token'
```

Read session status:

```bash
curl "${MCP_URL%/mcp}/control/status" \
  -H 'Authorization: Bearer admin-token'
```

## Stdio transport

Start the default stdio MCP server with:

```bash
PYNODE_BROWSER_ALLOWED_ORIGINS='https://example.com' npm start
```

An MCP client launches this command directly and exchanges one JSON-RPC message per line. HTTP bearer tokens are not used for stdio.

## Backend selection

### Playwright

```bash
PYNODE_BROWSER_BACKEND=playwright \
PYNODE_BROWSER_TOKEN=task-token \
PYNODE_BROWSER_ALLOWED_ORIGINS='https://example.com' \
npm run start:http
```

Playwright is the default. The pinned package and matching Chromium browser should be updated together.

### Standalone Chrome or Chromium through CDP

```bash
PYNODE_BROWSER_BACKEND=chrome-cdp \
PYNODE_BROWSER_TOKEN=task-token \
PYNODE_BROWSER_CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
PYNODE_BROWSER_ALLOWED_ORIGINS='https://example.com' \
npm run start:http
```

If `PYNODE_BROWSER_CHROME_PATH` is empty, the driver checks common Chrome/Chromium locations and Playwright's installed Chromium. Each session uses a dedicated profile and loopback-only debugging port.

### Embedded Tauri WebView

```bash
PYNODE_BROWSER_BACKEND=embedded \
PYNODE_BROWSER_EMBEDDED_URL='http://127.0.0.1:8795' \
PYNODE_BROWSER_EMBEDDED_TOKEN='native-controller-token' \
PYNODE_BROWSER_TOKEN=task-token \
PYNODE_BROWSER_ALLOWED_ORIGINS='https://example.com' \
npm run start:http
```

The embedded backend is an HTTP adapter. It requires a separately running PyNode native Tauri controller implementing the `/v1/session` and `/v1/pages` control contract in `src/backends/embedded-backend.js`. The controller and its native UI are not included in this package.

## Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `PYNODE_BROWSER_TRANSPORT` | `stdio` | `stdio` or `http`; `--transport http` also works |
| `PYNODE_BROWSER_BACKEND` | `playwright` | `playwright`, `chrome-cdp`, or `embedded` |
| `PYNODE_BROWSER_HOST` | `127.0.0.1` | Loopback HTTP bind address |
| `PYNODE_BROWSER_PORT` | `0` | `0` selects an available port |
| `PYNODE_BROWSER_TOKEN` | empty | Required MCP bearer token for HTTP |
| `PYNODE_BROWSER_ADMIN_TOKEN` | empty | Separate token for pause/resume/status endpoints |
| `PYNODE_BROWSER_VISIBLE` | `false` | Show the browser window |
| `PYNODE_BROWSER_ALLOWED_ORIGINS` | empty | Comma-separated origin allowlist; empty denies navigation |
| `PYNODE_BROWSER_MAX_PAGES` | `5` | Maximum pages per session |
| `PYNODE_BROWSER_NAVIGATION_TIMEOUT_MS` | `30000` | Navigation/action timeout |
| `PYNODE_BROWSER_ALLOW_DOWNLOADS` | `false` | Allow downloads into the artifacts directory |
| `PYNODE_BROWSER_ALLOW_PERSISTENT_PROFILE` | `false` | Retain the browser profile after closing |
| `PYNODE_BROWSER_ALLOW_SENSITIVE_ACTIONS` | `false` | Allow values explicitly marked secret |
| `PYNODE_BROWSER_PROFILE_DIR` | temporary path | Browser profile location |
| `PYNODE_BROWSER_ARTIFACTS_DIR` | temporary path | Download/artifact location |
| `PYNODE_BROWSER_MAX_SCREENSHOT_BYTES` | `5242880` | Screenshot size limit |
| `PYNODE_BROWSER_CHROME_PATH` | auto-detect | Chrome/Chromium executable override |

## Available tools

- `browser_capabilities`
- `browser_navigate`
- `browser_back`, `browser_forward`, `browser_reload`
- `browser_snapshot`
- `browser_click`, `browser_type`, `browser_select`, `browser_scroll`
- `browser_wait`
- `browser_screenshot`
- `browser_pages`, `browser_close_page`
- `browser_request_takeover`
- `browser_close`

Structured errors include `NAVIGATION_DENIED`, `NAVIGATION_FAILED`, `STALE_REFERENCE`, `ELEMENT_NOT_FOUND`, `ACTION_TIMEOUT`, `UNSUPPORTED_CAPABILITY`, `SESSION_CLOSED`, `USER_CONTROL_ACTIVE`, and `APPROVAL_REQUIRED`.
