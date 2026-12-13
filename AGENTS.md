# AGENTS.md

## Layout

- `packages/core` — UI-free logic: AerolVM SDK wrapper, config loading/writing, private-key
  storage, SSH command helpers, error formatting.
- `packages/plugin-api` — what plugins import: `definePlugin`, the view schema, service
  interfaces, and `@lewdev/plugin-api/testing` (a fake context for plugin tests).
- `packages/host` — loads plugins and runs them (views, actions, commands, hooks, settings,
  secrets), installs and updates them (signed index, archives, lockfile), and talks to the sandbox
  companion over `execStream`.
- `packages/server` — `lewdev serve`: loopback HTTP and a WebSocket JSON-RPC to the web UI.
- `apps/tui` — the OpenTUI React terminal app and the `lewdev` binary (TUI, CLI, `serve`).
- `apps/web` — the React web UI, embedded in the binary at build time.
- `plugins/*` — the official plugins: `agent-auth`, `coding-agents`, `tasks`, `git`.
- `sandbox/` — `lewdev-sandbox`, the Go companion installed in sandboxes: agentd (coding agents
  over ACP), the channel to lewdev, the MCP server for agent tools, and the offline outbox.

**Core, plugin-api, host and server must never import React, OpenTUI, or anything from `apps/`.**
Plugins import only `@lewdev/plugin-api` (and `bun:` and `node:` modules); they never import
lewdev's packages or each other, and talk to other plugins through `ctx.services`.

## Commands

Run from the repository root:

- `bun install` — install workspace dependencies
- `bun run dev` — run the TUI with watch
- `bun run build` — compile the standalone binary to `dist/lewdev` (Windows: `dist/lewdev.exe`)
- `bun run check` — Biome format check, Biome lint, TypeScript, and tests
- `bun run format` — rewrite formatting with Biome
- `bun test packages/core` — core unit tests only
- `bun run build:plugins` — bundle each plugin to `plugins/<id>/dist/plugin.js`
- `bun run build:sandbox` — build `lewdev-sandbox` for linux amd64/arm64 into `dist/sandbox` (Go)
- In `sandbox/`: `go vet ./...` and `go test ./...`. The host's companion test and the
  coding-agents end-to-end test build the Go binary and skip without Go.

Bun may not be on `PATH` in non-login shells; use `~/.bun/bin/bun` when needed.

## Conventions

- Dependency versions are pinned exactly. Do not add `^` or `~` ranges.
- TypeScript is strict, with `noUncheckedIndexedAccess`; keep it clean.
- On Unix, config and key files use mode `0600` and directories use `0700`. On Windows,
  the config directory and its files use ACLs scoped to the current user. Tests must use
  temporary `XDG_CONFIG_HOME` values and must never touch the real `~/.config/lewdev`.
- `config.json` holds named profiles (`profiles`, `activeProfile`); a version 1 file (top-level
  `apiUrl`/`apiToken`) reads as the `default` profile. Private SSH blocks record their profile as
  `ssh-proxy --profile <name> <id>`; blocks without it use `default`. Never log or render tokens,
  and show a newly created API token's secret once without storing it.
- SDK calls go through `packages/core/src/client.ts`. The `AerolSdk` interface exists so tests can
  inject a fake instead of contacting a server.
- The TUI must not crash on SDK or filesystem errors: show an inline message or toast.
- The embedded terminal uses AerolVM terminal sessions over the API, not the system `ssh` binary.
  "Open terminal" attaches to the newest running PTY session named `lewdev`, or creates one
  (login shell, `/root`, sized to the panel). Ctrl+] detaches and the session keeps running; Open
  terminal reattaches. The Terminal group's Sessions page lists sessions, shows `sessionLog`
  output, kills one behind a confirmation, and starts extra numbered `lewdev-N` shells. It needs a
  running sandbox with a shell runtime; WASM and isolate sandboxes answer 501.
- The gateway SSH helpers remain for `lewdev ssh` (CLI) and SSH Settings. lewdev keeps gateway host
  keys in its own private `known_hosts` and never edits `~/.ssh/known_hosts`; "Trust gateway host
  keys" scans every gateway node with `ssh-keyscan` and saves each key, and "Forget saved host key"
  clears them with `ssh-keygen -R`, both behind a confirmation.
- Direct SSH (VS Code Remote-SSH, plain `ssh`, Cursor, JetBrains) defaults to a private connection:
  no exposed port. The `Host lewdev-<id>` block uses `ProxyCommand` to run
  `lewdev ssh-proxy <id>`, which bridges SSH's stdin/stdout to `exec /usr/sbin/sshd -i` in the
  sandbox through `MicroVM.execStream`. The proxy buffers client input until sshd's first output
  because the SDK drops writes before the stream is open. `HostKeyAlias lewdev-<id>` names the
  `known_hosts` entry. The CLI subcommand writes only the stream to stdout, errors to stderr, and
  exits with the remote code.
- "Set up SSH" offers private (default) or public mode. Both install `openssh-server`, create a
  per-sandbox lewdev key, add its public key to `/root/.ssh/authorized_keys`, write key-only sshd
  settings and record the sandbox host key through `exec`. Private mode stops there: no daemon and
  no exposed port. Public mode starts sshd, exposes TCP port 22 through AerolVM, and writes a
  `HostName`/`Port` block instead. Existing public-mode blocks keep working. User-supplied public
  keys may be added to `authorized_keys`; private keys are never accepted.
- lewdev owns `<config-dir>/ssh_config` with one `Host lewdev-<id>` block per sandbox. It adds one
  `Include` line (with a `# Added by lewdev` comment) at the top of `~/.ssh/config` only after the
  user confirms, and never changes anything else there. It never edits `~/.ssh/known_hosts`.
  Deleting a sandbox removes its block, its direct key and its `known_hosts` entry. SSH Settings
  switches between private and public mode, and offers Repair and Reset.
- Keep destructive actions behind a confirmation and never log the API token or private keys.
- Plugins: views are JSON trees (`list`, `detail`, `form`, `log`, `terminal`, `transcript`,
  `diff`, `message`, `stack`) that both the TUI and the web draw; never add a UI-specific escape
  hatch to one renderer only. Actions with `style: "destructive"` need a `confirm`; the host refuses
  them without one. Plugin data lives in `ctx.storage.dir` (`0700`); SQLite files there are `0600`.
  Secret settings go through `ctx.secrets` and are never written to settings files or logs.
- Running from source, the host version is `dev`, which skips plugins' `engines` check, and the
  companion comes from `dist/sandbox` (`bun run build:sandbox`). A release build installs the
  `lewdev-sandbox` attached to its own release, checked against the signed `SHA256SUMS`.

## Reference

- AerolVM docs: https://microvm.aerol.ai/
- SDK source types: `node_modules/@aerol-ai/aerolvm-sdk/dist/*.d.ts`

## UI

The web UI (`apps/web`) is built with lewui (@harlew-dev/lewui), copied into the app with its CLI
(see `apps/web/lewui.json`); this doesn't apply to the TUI. Follow the lewui skill. Before using a
component, read its page at https://ui.harlew.com/docs/<slug>.md (index:
https://ui.harlew.com/llms.txt) and its copied source in `apps/web/src/components/ui`; never guess
a prop. Add components with `npx -p @harlew-dev/lewui lewui add <name> --no-install`, then pin the
new dependencies exactly in `apps/web/package.json`. Use lewui components, not raw HTML, other UI
libraries or icon sets; colours, radii and shadows only from theme tokens; change a component's look
in the theme, not with className. The plugin view renderer (`apps/web/src/views.tsx`) still draws the
same JSON views as the TUI. Run `bun run check` before finishing.
