# pynode-mail

A standalone MCP server for the user's mail, contacts and calendar — no GUI.
It embeds [`flectar-mail-core`](../../../mail/crates/flectar-mail-core), the
headless core of [Flectar Mail](https://flectar.com), and serves the agent
tool surface Flectar Mail defines for its own agent access, so an agent gets
the same tools, the same policy model and the same limits whether it talks to
the app or to this server.

An MCP host (Claude Code, Codex, PyNode, …) starts the binary on stdio. The
server runs the core's sync engine against a mail profile and answers tool
calls from the local mail store.

License: AGPL-3.0-only, as the core it links.

## Building

```sh
cargo build --release
```

The crate path-depends on a checkout of the Flectar Mail repository at
`../../../mail` (that is, `pynode-plugins` and `mail` side by side under one
parent), and its `[patch.crates-io]` entries resolve `jmap-client` and
`web_atoms` from that checkout's vendored copies — the JMAP patches carry
protocol-interop fixes (proxy/TLS handling, RFC-compliant updates for Cyrus
and Fastmail), so building against crates.io's `jmap-client` instead silently
loses them.

## Quick start

```sh
# 1. Add an account (servers are discovered from the address)
PYNODE_MAIL_PASSWORD='…' pynode-mail account add --email jane@example.com

# 2. Let agents read the mail
pynode-mail agent-access on
```

Then point the MCP host at the binary:

```json
{
  "mcpServers": {
    "mail": {
      "command": "/path/to/pynode-mail"
    }
  }
}
```

## Accounts

`account add` validates the sign-in against the servers before saving
anything, and stores the password in the operating system's keychain (macOS
Keychain, Windows Credential Manager, or the Secret Service on Linux) — never
in the profile's databases. The password comes from `PYNODE_MAIL_PASSWORD` or
`--password`; prefer the environment variable so it stays out of the process
list.

```sh
# IMAP + SMTP, servers discovered from the address (provider config,
# Thunderbird's database, or the domain's MX host)
PYNODE_MAIL_PASSWORD='…' pynode-mail account add --email jane@example.com

# Explicit servers
PYNODE_MAIL_PASSWORD='…' pynode-mail account add --email jane@example.com \
    --imap mail.example.com:993 --smtp mail.example.com:465

# STARTTLS ports instead
PYNODE_MAIL_PASSWORD='…' pynode-mail account add --email jane@example.com \
    --starttls --imap mail.example.com:143 --smtp mail.example.com:587

# A different sign-in name and the name recipients see
PYNODE_MAIL_PASSWORD='…' pynode-mail account add --email jane@example.com \
    --username jane.doe --name "Jane Doe"

# Receive-only (no SMTP server)
PYNODE_MAIL_PASSWORD='…' pynode-mail account add --email jane@example.com \
    --imap mail.example.com --no-smtp

# POP3
PYNODE_MAIL_PASSWORD='…' pynode-mail account add --email jane@example.com \
    --protocol pop3 --imap mail.example.com:995 --no-smtp

# A test server on this machine (a local Dovecot, Mailpit, …), no encryption.
# --plain is for loopback testing: the password crosses only this machine,
# and the core allows password sign-in without TLS only this way.
PYNODE_MAIL_PASSWORD='…' pynode-mail account add --email test@localhost \
    --plain --imap 127.0.0.1:1143 --smtp 127.0.0.1:1025

# The same with Dovecot's defaults from the mail repo's own end-to-end
# tests: receive-only IMAP on the test port
PYNODE_MAIL_PASSWORD='…' pynode-mail account add --email test@localhost \
    --plain --imap 127.0.0.1:1143 --no-smtp

# JMAP (e.g. Fastmail, with an app password)
PYNODE_MAIL_PASSWORD='…' pynode-mail account add --email jane@fastmail.com \
    --protocol jmap --jmap-url https://api.fastmail.com/jmap/session

# The accounts the profile has, as JSON
pynode-mail account list
```

### Local mail: no server, no keychain

`account import` files saved mail into the profile's **local mail** — folders
that exist only on this device. That needs no mail server and no keychain
entry, so it also works where secure storage is unavailable. It takes mbox
files (with or without an extension), maildirs, `.eml`/`.msg` files, and ZIP
archives of them; each mbox file becomes a folder named after the file.
Messages already imported are skipped, so the same command can be run again
to pick up new arrivals.

```sh
# This machine's Unix mail spool (the mail cron and local daemons deliver)
pynode-mail account import /var/mail/$USER

# An mbox export, a maildir, a folder of .eml files
pynode-mail account import ~/Downloads/Inbox.mbox
pynode-mail account import ~/Maildir
pynode-mail account import saved-messages/*.eml
```

Agents then read the imported mail like any account's: `list_folders` shows
the folders, `list_messages`/`read_message` their contents.

OAuth providers (Gmail, Microsoft 365) are not covered by `account add`; they
need a browser sign-in with registered client IDs. To use one, set the
account up in Flectar Mail and run this server against that profile:

```sh
pynode-mail --flectar-profile
```

The keychain entries are per profile, so the server then reads the exact
secrets the app stored — nothing is copied.

## Agent access

Agents see nothing until access is on. Reading is the only right access
itself gives; every other capability is a separate grant:

```sh
# Read-only access
pynode-mail agent-access on

# Also let agents write drafts and mark messages read/flagged
pynode-mail agent-access on --allow drafts --allow mark

# Everything: drafts, attach, save, mark, move, label
pynode-mail agent-access on --allow drafts --allow attach --allow save \
    --allow mark --allow move --allow label

# The current policy, as JSON
pynode-mail agent-access status

# Off again
pynode-mail agent-access off
```

The policy lives in the profile's settings and is read on every call, so a
change applies to the next call without a restart. A profile shared with
Flectar Mail sees the same switches in its Settings, AI agents page, which
additionally hides accounts and folders per id.

## Tools

| Tool | Effect | Grant needed |
| --- | --- | --- |
| `list_accounts` | Accounts agents may read | access |
| `list_folders` | Folders agents may read, with roles | access |
| `list_labels` | The user's labels | access |
| `list_messages` | Messages of a folder, newest first | access |
| `search_messages` | Gmail-style query over readable folders | access |
| `read_message` | Sender, recipients, subject, text, attachments | access |
| `read_conversation` | A whole conversation, oldest first | access |
| `search_contacts` | Contacts matching a name or address | access |
| `list_events` | Calendar events in a time range | access |
| `save_attachment` | Save an attachment as a new file | save |
| `create_draft` | New plain-text draft, optionally a reply | drafts |
| `update_draft` | Change a draft an agent wrote | drafts |
| `mark_messages` | Mark read/unread, flagged/unflagged | mark |
| `move_messages` | Move between the account's own folders | move |
| `label_messages` | Add and remove labels | label |

Agents cannot send. Drafts wait in Drafts for the user to review and send
from any mail client. (The app's `send_draft` tool opens the draft in its
window for the user to send; a headless server has no window, so the tool is
omitted.)

## Profiles

A profile is the directory the mail store lives in:

- **Default:** a profile of the server's own in the platform's data directory
  (`pynode-mail` under `~/Library/Application Support`, `%APPDATA%`, or
  `~/.local/share`).
- **`--profile DIR`** (or `PYNODE_MAIL_PROFILE`): an explicit directory.
- **`--flectar-profile`:** Flectar Mail's own profile — its accounts, its
  keychain entries, its agent-access settings.

One profile has one sync engine: do not run this server and Flectar Mail (or
two copies of the server) against the same profile at the same time.

## What agents are kept from

The call layer is ported from Flectar Mail's agent server and enforces:

- The `AgentAccess` scope above; Spam and Trash stay hidden until shown, and
  end-to-end encrypted messages and their attachments are withheld.
- Rate limits: 120 calls and 100 changed messages per minute, at most 100
  messages per change.
- Content caps: 20k characters of a message's text, 40k of a conversation's.
- File safety: attachments save only as new files, never over one, never in
  hidden or autostart folders, and never with a type Windows Explorer would
  open on sight; files agents attach are opened without following links.
- An activity log (`agent_activity` in the mail store) records what each
  agent did — tool, account, item count — without message content, so changes
  can be undone.

## Diagnostics

Logs go to stderr (stdout is the protocol), `warn` by default:

```sh
PYNODE_MAIL_LOG=info pynode-mail
```

A locked or unreachable keychain (an SSH session, a locked Linux session)
makes account sync fail with a `CredentialStoreUnavailable` error until the
keyring is unlocked; reading already-synced mail still works.

## Layout

| File | Origin |
| --- | --- |
| `src/main.rs` | New: CLI, host harness, `account` and `agent-access` commands |
| `src/mcp.rs` | Adapted from `src/agents/bridge.rs` (rmcp handshake, tool listing) |
| `src/tools.rs` | Ported from `src/agents/tools.rs`, `send_draft` dropped |
| `src/server.rs`, `src/server/` | Ported from `src/agents/server.rs`: policy, scope, limits, handlers |
| `src/protocol.rs` | Ported from `src/agents/protocol.rs` (request/response shape) |
| `src/sandbox.rs` | Ported from `src/agents/sandbox.rs` (Flatpak share checks) |
| `src/recipient_field.rs` | Ported from `src/recipient_field.rs` (address parsing) |
| `src/util.rs` | Shell quoting, Flatpak id, shell-file name guard |
