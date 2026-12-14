# lewdev as a development environment

> Status: Phases 1–8 built (committed on `plugins-and-web-ui`) · Updated: 2026-12-14

lewdev today is a TUI and CLI for AerolVM sandboxes. This plan turns it into a full development
environment: **plugins** that add tabs, actions and CLI commands; **coding agents** (Claude Code,
Codex, OpenCode) driven through their ACP adapters, shown in lewdev's own chat UI and stored on your
machine; **tasks** with projects and
tags that can be assigned to sandboxes and created by the agents working in them; **git**; and a
**web UI** that shows everything the TUI shows, plugins included. Plugins install and update from
GitHub releases, checked on every launch.

## Parts

| Plan                                         | Covers                                                                                                           |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [plugins.md](plugins.md)                     | Manifest, contribution points, the `ctx` API, runtime and trust, settings and secrets, hooks                     |
| [views.md](views.md)                         | The view schema plugins return, and how the TUI and web render it                                                |
| [distribution.md](distribution.md)           | Installing from GitHub, the official plugins repo, signing, the lockfile, launch-time update checks              |
| [web.md](web.md)                             | `lewdev serve`: auth by one-time URL and cookie, transport, assets                                               |
| [sandbox-companion.md](sandbox-companion.md) | `lewdev-sandbox`: the small binary in each sandbox (agentd, agent tools, outbox) and the channel to it           |
| [agents.md](agents.md)                       | The coding-agents plugin: preparing sandboxes, ACP conversations stored on the host, credentials from agent-auth |
| [tasks.md](tasks.md)                         | The tasks plugin: projects, tags, assignment, agent-created tasks, sync                                          |

## Goals

1. **One plugin, every frontend.** A plugin written once appears in the TUI, the web UI and the CLI.
2. **One binary.** `lewdev` is the TUI, `lewdev serve` the web UI, `lewdev <command>` the CLI.
3. **Official plugins first, third-party possible.** Mostly official plugins for now, without
   closing the door on other people's.
4. **Agents work while you're away.** A conversation keeps going when lewdev is closed, and what it
   did is there when you come back, even after the sandbox is gone.
5. **Agents are first-class users of lewdev.** An agent in a sandbox can read its assigned task,
   update it, and create new tasks.
6. **Keep today's rules.** Core stays UI-free, tokens and private keys are never logged or
   rendered, destructive actions sit behind a confirmation, and the TUI never crashes on an SDK or
   filesystem error ([AGENTS.md](../../AGENTS.md)).

### Non-goals (for now)

- A hosted multi-user web UI. `serve` is local-only; the design keeps a seam for users later.
- Isolating third-party plugins in their own process. The plugin boundary is message-shaped so
  this can come later without changing plugins.
- Plugin-supplied web components. The escape hatch is designed in [views.md](views.md#escape-hatch-later),
  not built.

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | **Plugins return views as data.** A plugin never renders. It returns a tree of a small set of primitives (list, detail, form, log, terminal, transcript, diff) with actions, and each frontend renders it. See [views.md](views.md).                                                                                                                                                             |
| D2  | **One binary, several frontends.** The web UI is built in, not a plugin, because plugins build on it. Its assets are embedded in the binary.                                                                                                                                                                                                                                                     |
| D3  | **A new `packages/host`** holds the plugin loader, registries, view runtime, action dispatch, the event bus and the task store. Like core, it never imports React, OpenTUI or `apps/`. The TUI uses it in-process; `serve` puts it behind a WebSocket.                                                                                                                                           |
| D4  | **Plugins run in-process as ESM bundles for now,** loaded with dynamic `import()`. Everything that crosses the host↔plugin boundary is JSON-serializable, so a subprocess transport (JSON-RPC over stdio) can be added for third-party plugins without changing the plugin API.                                                                                                                  |
| D5  | **Plugins get capabilities, not credentials.** `ctx.sandbox.exec`, `ctx.secrets` and similar; never the AerolVM API token, the config file or another plugin's secrets. Declared permissions are shown at install. Until D4's subprocess transport exists they are a contract, not a sandbox, and the install prompt says so for third-party plugins.                                            |
| D6  | **GitHub releases are the registry.** Official plugins live in one monorepo, `harlew-dev/lewdev-plugins`, with a signed `index.json`; any `owner/repo` with releases works too; `lewdev plugin link <path>` loads a local plugin for development. See [distribution.md](distribution.md).                                                                                                        |
| D7  | **Check for updates on every launch, never block on it.** One request for the official index (not the rate-limited API), one for lewdev, conditional requests for third-party repos. Signed plugin updates within the same major version install automatically; lewdev itself and major versions ask first.                                                                                      |
| D8  | **A small Go binary in each sandbox, `lewdev-sandbox`,** ported from legacy `lewbox-agentd` with its tests. It prepares sandboxes for agents, drives conversations over ACP, serves agent tools over MCP, and keeps an outbox. It's released with lewdev and its version always matches. See [sandbox-companion.md](sandbox-companion.md).                                                       |
| D9  | **The host reaches the sandbox, never the other way round.** One `execStream` per sandbox carries a framed channel to the companion. Sandboxes need no route to your machine, and no port is exposed. The companion's on-disk logs are the source of truth, so a conversation survives disconnects. A dial-home WebSocket transport can carry the same frames later, for hosted mode.            |
| D10 | **lewdev is the client; the agents' CLIs are engines.** Every conversation is driven by agentd through the agent's ACP adapter and shown in lewdev's own chat UI, in the TUI and the web. Node, the CLI and the adapter are installed in the sandbox when first needed. The agent's own CLI in a terminal is an escape hatch that resumes the same session.                                      |
| D11 | **Tasks live on the host.** A SQLite database per profile in the config directory is the source of truth. Sandboxes get a snapshot of what's assigned to them and an outbox for changes; agents create and update tasks through MCP tools. The store is an interface so a server-backed one can replace it.                                                                                      |
| D12 | **Credentials come from agent-auth.** coding-agents _requires_ the agent-auth plugin, which provides the `credentials` service; coding-agents asks it before every adapter start. Pulled secrets are written into the sandbox, never to lewdev's own disk.                                                                                                                                       |
| D13 | **`serve` binds to localhost and authenticates with a one-time URL.** `/?token=…` sets an `HttpOnly`, `SameSite=Strict` session cookie and redirects the token out of the address bar. `Host` and `Origin` are checked. See [web.md](web.md).                                                                                                                                                    |
| D14 | **Conversations are stored on the host.** Events stream from agentd over the channel into a SQLite database per profile and are acknowledged; until then the sandbox keeps them. Viewers follow from the host, never through a stream into the sandbox, and history outlives the sandbox. The store is an interface, for multi-user `serve` later. See [agents.md](agents.md#conversations-d14). |

## How it fits together

```
┌──────────────────────────── lewdev (one binary) ─────────────────────────────┐
│  apps/tui (OpenTUI)        apps/web (React SPA, embedded)       CLI commands │
│        │ in-process               │ WebSocket (serve)                 │      │
│        └───────────────┬──────────┴───────────────────────────────────┘      │
│                  packages/host                                               │
│   plugin loader · registries (tabs, actions, commands, hooks, services,      │
│   agent tools) · view runtime · event bus · task store (SQLite) · updater    │
│                        │                     │                               │
│                  packages/core          plugins (ESM bundles)                │
│   AerolVM SDK · config · keys · SSH     agent-auth · coding-agents · tasks   │
│                                         · git · …                            │
└────────────────────────┬─────────────────────────────────────────────────────┘
                         │ AerolVM API: exec, execStream, PTY sessions, files
┌────────────────────────▼──────────── sandbox ────────────────────────────────┐
│  lewdev-sandbox: agentd (ACP) · MCP server (agent tools) · outbox · channel  │
│  Node · agent CLIs · ACP adapters (installed on demand) · PTY sessions       │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Repository layout

```
packages/core          unchanged: SDK wrapper, config, keys, SSH, update
packages/host          NEW: plugin runtime, registries, view runtime, task store, channel client
packages/plugin-api    NEW: published as @lewdev/plugin-api; types, definePlugin, view builders
apps/tui               renders built-in screens and the view schema
apps/web               NEW: React SPA rendering the same views; built and embedded at compile time
sandbox/               NEW: Go module for lewdev-sandbox (linux amd64 and arm64)
```

Official plugins live in `harlew-dev/lewdev-plugins`, not here, so they release on their own
schedule. While the plugin API is unstable (`apiVersion` 0), they can live in `plugins/` in this
repo and move out at 1.0.

## Prior art

The archived Lewbox plans solved several of these problems in production. Read them before
building the matching part:

- `~/dev/Archive/lewbox/plans/agents/agentd.md`: ACP, the agent specs, the channel frames, the
  on-disk layout, upgrades. [sandbox-companion.md](sandbox-companion.md) ports it.
- `~/dev/Archive/lewbox/plans/agents/conversations.md`, `turns-and-events.md`, `storage-and-uploads.md`,
  `approvals-and-questions.md`: the conversation, event and chunk shapes [agents.md](agents.md) stores.
- `~/dev/Archive/lewbox/plans/lessons.md`: AerolVM traps (session names aren't unique, streams
  don't count as activity, agents need a login shell, Codex's `~/.codex` race).
- `~/dev/Archive/lewbox/plans/plugins/*.md`: extension points and dashboard slots.
- `~/dev/Archive/legacy/lewbox-gateway/internal/agentd/`: the Go code and tests to port.
- `../harrisonclewis/agent-auth/.agents/plans/README.md`: the `/v1/pull` contract (files, env, `refresh_by`).

## Build order

Each phase ships something usable and keeps `bun run check` green.

1. **Host layer and tab registry.** Move app state and SDK orchestration that the TUI owns into
   `packages/host`; turn the sandbox page's fixed `Page` union into a registry of tabs that
   built-ins register through. No visible change.
2. **Plugin API v0 and `plugin link`.** Manifest, loader, settings and secrets, hooks, actions,
   CLI commands, the view schema and its TUI renderer. **agent-auth** is the first plugin: settings,
   a "Sync credentials" action and a `sandbox.created` hook.
3. **`lewdev serve`.** Auth, WebSocket transport, the web renderer for the view schema, and web
   versions of the core pages (sandbox list, details, terminal through xterm.js). This comes early on
   purpose: the schema has to be designed against two renderers, not retrofitted.
4. **Distribution.** The official plugins repo and CI, the signed index, install, update, rollback,
   the lockfile, launch-time checks and compatibility checks.
5. **lewdev-sandbox.** Port agentd and its tests, the channel over `execStream`, installing Node,
   CLIs and adapters on demand, the MCP server for agent tools, the outbox.
6. **Coding agents.** Agent specs, credentials before every adapter start, the conversation store
   and sync, the transcript view (TUI and web), approvals and questions, queue, steer, cancel, and
   Open in terminal.
7. **Tasks.** Store, views (home tab and sandbox tab), CLI, agent tools, assign to a sandbox,
   "Run with agent".
8. **Git.** Status, diff, log, branches, commit and push; a worktree per conversation.

Later: subprocess plugin transport, web custom panels, multi-user `serve`, tasks across machines.

## Implementation status

Phases 1–8 are built. Where the code differs from these plans, the code wins:

- **Views** are a `views` array of contributions, each with a `placement` (`sandbox-tab`, `home-tab`,
  `page`), not separate `sandboxTabs`/`homeTabs`/`pages` maps. Plugins start hooks themselves only for
  `agent.beforeStart` and `turn.finished` (`ctx.hooks.run`).
- **Settings** are in `plugin-settings/<profile>/<id>.json` and secrets in `secrets/<profile>/<id>.json`
  (`0600`); plugin data in `plugin-data/<id>/<profile>/` (`0700`, made on first use).
- **Plugins bundle `@lewdev/plugin-api`** into their `dist/plugin.js`; it's small and has no runtime
  state, so there's no shared-module resolution to get wrong.
- **Official plugins** live in this repository (`plugins/*`), not `harlew-dev/lewdev-plugins`, and are
  published to the rolling `plugins` release of `harlew-dev/lewdev` by a manual workflow. The index is
  signed with **the release key** (open question 5), under a domain-separated message
  (`"lewdev-plugins index\n"` + the index), so a signature can't be replayed as a release's
  `SHA256SUMS` or the other way round. Third-party releases sign `"lewdev-plugin <id> v<version>\n"` +
  `SHA256SUMS`, checked against the manifest's key and pinned on first install.
- **`@lewdev/server`** is its own package; the web UI is embedded in the binary as a virtual module
  (`lewdev-web-assets`) through a `Bun.build` plugin, and built on the fly when running from source.
- **Running from source** reports host version `dev`, which skips `engines` checks, and installs the
  companion from `dist/sandbox`.
- **Companion:** queued agent-tool calls are replayed with `caller.queuedId` and `caller.queuedAt`, so
  tools can be idempotent and order changes by when the agent made them. agentd keeps events in its
  JSONL log; the host resumes after the last event it stored (no ack or pruning yet).
- **Tasks** live in the plugin's store with operations applied once by id and last-writer-wins per
  field; agents get a snapshot in `/root/.lewdev/cache/tasks/assigned.json`.
- **Git** runs `git` through `exec` (no companion needed). Worktrees per conversation come from
  agentd (`worktree: {branch}` on the first prompt); the Git tab lists and removes them.
- **Not yet:** search over stored text is a `LIKE` query (no FTS); the coding-agents `AgentsService`
  has no `on()` (views watch `ctx.events`); turns taken in Open in terminal aren't imported; "Write
  commit message" with an agent; web custom panels; multi-user `serve`.

## Open questions

1. **Tasks across machines.** A SQLite file on one laptop doesn't follow you to another. Options:
   keep it local until multi-user `serve` exists; sync through a small always-on "home" sandbox; or
   export and import. See [tasks.md](tasks.md#open-questions).
2. **Keeping a sandbox awake during a long turn.** _Decided 2026-12-14: no work for now._ AerolVM
   timers are all off unless set ([lifecycle](https://microvm.aerol.ai/lifecycle/)), and lewdev sets
   none at create, so a sandbox without its own timers (and no server-wide `SB_IDLE_TIMEOUT_MIN`) runs
   through a long turn. Only sandboxes the user gave an idle timer are at risk; age timers stop them
   regardless.
3. **Credentials in snapshots.** _Decided 2026-12-14: accepted for now._ Pulled credentials stay in
   `~` and a snapshot captures them. Revisit with a `snapshot.before` hook or `/run` links later.
4. **Built-in pages on the web.** _Decided 2026-12-14: all of them._ The web UI is a full clone of the
   TUI: every built-in page (create, delete, resize, lifecycle, snapshots, ports, custom domains,
   network, sessions, files, SSH, account, audit log) must work on the web too. See
   [views.md](views.md#built-in-pages).
5. **A separate signing key for official plugins,** or reuse the release key? [distribution.md](distribution.md)
   proposes a separate one.
