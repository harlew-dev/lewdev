# Plugins

> Status: Draft · Phase 2 · Updated: 2026-12-13

A plugin is a single ESM bundle plus a manifest. It contributes tabs, actions, CLI commands, hooks,
settings, services other plugins can use, and tools that agents in a sandbox can call. It runs in the
lewdev process (D4) and reaches sandboxes and the outside world only through `ctx` (D5).

## The manifest

`lewdev-plugin.json`, at the root of the release archive:

```json
{
  "id": "tasks",
  "name": "Tasks",
  "version": "1.2.0",
  "description": "Projects, tags and tasks, assignable to sandboxes and agents.",
  "apiVersion": 0,
  "engines": { "lewdev": ">=0.5.0 <1.0.0" },
  "main": "dist/plugin.js",
  "permissions": ["sandbox.exec", "sandbox.files", "storage", "agentTools"],
  "network": [],
  "requires": {},
  "uses": { "agents": "^1" },
  "provides": ["tasks"]
}
```

- **`id`** is lowercase and hyphenated, unique, and becomes the CLI namespace (`lewdev tasks …`).
  Core command names (`ssh`, `update`, `plugin`, `serve`, …) are reserved.
- **`apiVersion`** is the plugin API major version. The host supports a range and refuses anything
  outside it, with a message that names the update that fixes it.
- **`engines.lewdev`** is checked before install, before update, and before lewdev updates itself
  ([distribution.md](distribution.md#compatibility)).
- **`permissions`** and **`network`** (allowed origins for `ctx.fetch`) are shown at install and
  enforced by `ctx` (see [Trust](#runtime-and-trust)).
- **`requires`** names plugins it can't work without, with a version range: coding-agents requires
  agent-auth. Installing a plugin installs what it requires ([distribution.md](distribution.md#dependencies));
  a missing or incompatible requirement disables it at load with the reason. Requirements load first.
- **`uses`** names services the plugin can use if they exist: the tasks plugin shows "Run with agent"
  only when `agents` is provided. **`provides`** names services it registers.
- The manifest is read without loading the code, so `plugin list` and the install prompt never
  run plugin code.

## The entry point

```ts
import { definePlugin, view } from "@lewdev/plugin-api";

export default definePlugin({
  settings: {
    url: { type: "url", label: "agent-auth URL" },
    token: { type: "secret", label: "Profile token" },
    autoSync: { type: "boolean", label: "Sync into new sandboxes", default: true },
  },
  sandboxTabs: [{ id: "agents", title: "Agents", order: 40, render: (ctx, state) => view.list({…}) }],
  homeTabs: [{ id: "tasks", title: "Tasks", render: … }],
  actions: [{ id: "sync", title: "Sync credentials", scope: "sandbox", run: async (ctx, args) => … }],
  commands: [{ name: "sync", summary: "Write agent logins into a sandbox", run: async (ctx, argv) => … }],
  hooks: { "sandbox.created": async (ctx, e) => … },
  services: { credentials: (ctx) => ({ pull: async (sandbox, agent) => … }) },
  agentTools: [/* see sandbox-companion.md */],
  activate: async (ctx) => {}, // optional, once per profile
});
```

`@lewdev/plugin-api` is an **external** of the bundle: the host provides it at load time, so plugins
stay small and always talk to the API version they were checked against.

## Contribution points

| Point         | Where it appears                                                                | Notes                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sandboxTabs` | A tab on a sandbox's page, in TUI and web                                       | Built-in tabs (Overview, Terminal, SSH, Files, Network…) register the same way, with `order`                                                                   |
| `homeTabs`    | Beside Sandboxes, Snapshots, Account                                            | Tasks uses this                                                                                                                                                |
| `actions`     | Action menus, keyboard shortcuts, the web's buttons, `lewdev <id> run <action>` | `scope`: `global`, `sandbox`, or a view item. `confirm` puts it behind a confirmation                                                                          |
| `commands`    | `lewdev <id> <name> …`                                                          | Print to stdout, errors to stderr, exit codes like the rest of the CLI                                                                                         |
| `hooks`       | Lifecycle events (below)                                                        | Time-limited (10 s default); an error is a toast, never a crash, and never blocks the core action unless the hook is a `before` hook that returns `{ cancel }` |
| `settings`    | Plugins page (TUI and web), `lewdev <id> config`                                | Per profile; `secret` fields go to the secret store                                                                                                            |
| `services`    | Other plugins, through `ctx.services.get("name")`                               | Typed by interfaces published in `@lewdev/plugin-api` (`CredentialsService`, `AgentsService`, `TasksService`, `GitService`)                                    |
| `agentTools`  | MCP tools for agents in sandboxes                                               | Run on the host; see [sandbox-companion.md](sandbox-companion.md#agent-tools)                                                                                  |

### Hooks

| Event                  | Payload                         | Use                                                                        |
| ---------------------- | ------------------------------- | -------------------------------------------------------------------------- |
| `app.start`            | profile                         | Warm caches                                                                |
| `profile.changed`      | old, new profile                |                                                                            |
| `sandbox.created`      | sandbox                         | agent-auth writes logins when `autoSync` is on                             |
| `sandbox.started`      | sandbox                         | Re-pull short-lived credentials                                            |
| `sandbox.beforeDelete` | sandbox                         | Can cancel, with a reason                                                  |
| `sandbox.deleted`      | sandbox id                      | Tasks unassigns its tasks                                                  |
| `snapshot.before`      | sandbox                         | Strip credentials (open question in [agents.md](agents.md#open-questions)) |
| `agent.beforeStart`    | sandbox, agent, mode            | Contributes `env` and `files` for the agent's start                        |
| `turn.finished`        | conversation, turn, stop reason | Tasks moves the task to review                                             |

## The `ctx` API

Everything a plugin can do goes through `ctx`. Every argument and result is JSON-serializable (D4).

| Member                                             | What it does                                                                   | Permission          |
| -------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------- |
| `ctx.profile`                                      | Name and API URL of the active profile (never the token)                       | —                   |
| `ctx.sandboxes.list/get`                           | Read sandboxes                                                                 | —                   |
| `ctx.sandbox(id).exec(cmd, opts)`                  | Run a command; returns stdout, stderr, exit code                               | `sandbox.exec`      |
| `ctx.sandbox(id).files.read/write/stat`            | Files in the sandbox                                                           | `sandbox.files`     |
| `ctx.sandbox(id).sessions.create/attach/list/kill` | PTY sessions (same rules as Open terminal)                                     | `sandbox.sessions`  |
| `ctx.sandbox(id).companion`                        | Calls into `lewdev-sandbox` (agentd, outbox)                                   | `sandbox.companion` |
| `ctx.settings`                                     | This plugin's settings for the active profile                                  | —                   |
| `ctx.secrets.get/set/delete`                       | This plugin's secrets for the active profile                                   | —                   |
| `ctx.storage`                                      | A private SQLite database (`bun:sqlite`) in the plugin's data directory        | `storage`           |
| `ctx.fetch`                                        | HTTPS to origins in `network` (or the URL in a `url` setting)                  | —                   |
| `ctx.services.get(name)`                           | Another plugin's service, or `undefined`                                       | —                   |
| `ctx.events.emit/on`                               | Plugin events; other plugins and views can subscribe                           | —                   |
| `ctx.toast`, `ctx.confirm`, `ctx.navigate`         | UI feedback, rendered by whichever frontend is active                          | —                   |
| `ctx.log`                                          | Structured log to `<config-dir>/logs/<plugin>.log`; secret values are redacted | —                   |

## Runtime and trust

- **Loading.** On start, the host reads `plugins.lock.json`, checks each enabled plugin's
  `apiVersion` and `engines`, and `import()`s its `main`. **Spike first:** confirm that a `bun build
  --compile` binary can `import()` a file from disk and resolve `@lewdev/plugin-api` to the host's
  copy (through a global the host sets, or a loader plugin). If it can't, plugins run in a Bun
  Worker, which is the first step towards D4's subprocess transport anyway.
- **Failure isolation.** A plugin that throws while loading is disabled for the session with a
  toast and an entry on the Plugins page. Every call into a plugin (render, action, hook) is wrapped:
  an exception becomes an inline error in its view, never a crash (AGENTS.md).
- **Trust.** In-process code can read anything the user can, so `permissions` are a contract that
  `ctx` enforces, not a sandbox. The install prompt shows the permissions and network origins. Official
  plugins (signed by the official key) install without further warnings. Third-party plugins show:
  "This plugin runs with your user's access. Install only plugins you trust."
- **Later: subprocess transport.** The same plugin bundle runs under `lewdev plugin-host <id>`, a
  child process speaking JSON-RPC over stdio, with `ctx` proxied. Third-party plugins default to it;
  permissions become a real boundary. Nothing in the plugin API changes because of D4.

## Settings and secrets

- **Settings** live in `config.json` under the profile:
  `profiles.<name>.plugins.<id>.settings`. A version 2 file without `plugins` reads as empty.
- **Secrets** live in `<config-dir>/secrets/<profile>/<plugin-id>.json`, mode `0600` (Windows: the
  config directory's ACLs). They're never in `config.json`, never logged, and never rendered; a
  `secret` setting shows as `set` or `not set`.
- **Enabling** is global (`plugins.lock.json`), settings are per profile. Disabling keeps settings
  and secrets; `plugin remove` asks whether to delete them, behind a confirmation.

## Plugin data on disk

```
<config-dir>/plugins.lock.json                   installed plugins, versions, sources, hashes, enabled
<config-dir>/plugins/<id>/<version>/             unpacked release (manifest, dist/, assets/)
<config-dir>/plugin-data/<id>/<profile>/         ctx.storage and the plugin's files
<config-dir>/secrets/<profile>/<id>.json         0600
<config-dir>/logs/<id>.log                        rotated at 5 MB
```

## Testing

- `@lewdev/plugin-api/testing` exports a fake host: a fake `AerolSdk`, an in-memory secret store, a
  temporary `XDG_CONFIG_HOME`, and a view renderer that returns the view tree for assertions.
- The host's tests load fixture plugins (a good one, one that throws while loading, one with the
  wrong `apiVersion`, one that hangs in a hook).

## Open questions

1. **Hot reload.** `plugin link` should reload on file change. Do installed updates apply on the next
   launch only (simple, proposed) or hot-swap when no view of the plugin is open?
2. **Per-profile enabling.** Is there a case for a plugin that's on for one profile and off for
   another, or are settings enough?
