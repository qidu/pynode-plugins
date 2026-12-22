# pynode-plugins

Standalone MCP servers for PyNode and other MCP hosts. Each directory under
`mcps/` is a self-contained server with its own toolchain, README and tests.

## mcps/pynode_mail

A standalone MCP server for the user's mail, contacts and calendar — no GUI.
It embeds [`flectar-mail-core`](https://github.com/flectar/mail/tree/main/crates/flectar-mail-core), the
headless core of [Flectar Mail](https://github.com/flectar/mail), and serves the same
agent tool surface the app defines for its own agent access: reading mail,
search, contacts, calendar, drafts, labels, attachment saving — under the
same policy model, grants and limits.

- Language/toolchain: Rust (own workspace; path-depends on the `mail`
  checkout beside this repo)
- Transport: stdio
- Accounts: `pynode_mail account add` (password in the OS keychain), or
  `pynode_mail account import` for local mbox/maildir mail with no server
- Docs: [mcps/pynode_mail/README.md](mcps/pynode_mail/README.md)

```sh
cd mcps/pynode_mail && cargo build --release
```

## mcps/pynode_browser

A standalone MCP server for browser automation. It drives a browser through
Playwright, an embedded WebView, or an existing Chrome over CDP, and exposes
navigation, page snapshots, clicking, typing, scrolling and screenshots as
MCP tools.

- Language/toolchain: Node.js 22+
- Transports: stdio, or HTTP on loopback with bearer-token auth
  (`npm run start:http`) plus `/control/*` operator endpoints
- Docs: [mcps/pynode_browser/README.md](mcps/pynode_browser/README.md)

```sh
cd mcps/pynode_browser && npm install
```
