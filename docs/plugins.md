# Plugins

Plugins add tabs, pages, actions and CLI commands to lewdev. What a plugin shows appears in both the TUI and the web UI ([`lewdev serve`](web.md)): plugins describe their views, and each frontend draws them.

## Official plugins

| Plugin          | Adds                                                                                                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent-auth`    | An **Agent logins** tab: writes Claude Code, Codex and OpenCode logins from your [agent-auth](https://github.com/harrisonclewis/agent-auth) server into sandboxes, and keeps them fresh |
| `coding-agents` | An **Agents** tab on each sandbox and an **Agents** home tab: conversations with Claude Code, Codex and OpenCode, stored on your machine. Needs `agent-auth`                            |
| `tasks`         | A **Tasks** home tab and sandbox tab: tasks with projects and tags, assigned to sandboxes and handed to agents, which can read and create them too                                      |
| `git`           | A **Git** tab on each sandbox: status, diffs, history, branches, commits, pushes and worktrees                                                                                          |

```sh
lewdev plugin install coding-agents   # installs agent-auth too
lewdev plugin install tasks git
lewdev plugin list
```

Restart lewdev after installing. Plugins can also be managed from the **Plugins** page.

## Installing and updating

| Command                                        | Does                                                                                   |
| ---------------------------------------------- | -------------------------------------------------------------------------------------- |
| `lewdev plugin browse`                         | Lists the official plugins                                                             |
| `lewdev plugin install <id>`                   | Installs an official plugin and the plugins it requires                                |
| `lewdev plugin install owner/repo`             | Installs a third-party plugin from a GitHub repository's latest release                |
| `lewdev plugin link <path>`                    | Loads a plugin from a folder on every start, for developing one                        |
| `lewdev plugin update [<id>]`                  | Downloads updates; they're switched to on the next start                               |
| `lewdev plugin rollback <id>`                  | Goes back to the version before the last update, and stops updating it automatically   |
| `lewdev plugin updates <id> auto\|notify\|off` | How updates arrive                                                                     |
| `lewdev plugin enable\|disable <id>`           | Turns a plugin on or off without removing it                                           |
| `lewdev plugin remove <id> [--delete-data]`    | Removes a plugin; asks first, or pass `--yes`                                          |
| `lewdev plugin settings <id> [key=value…]`     | Shows or changes a plugin's settings                                                   |
| `lewdev plugin secret <id> <key>`              | Stores a secret setting, read from standard input, so it isn't in your shell's history |

lewdev checks for plugin updates when it starts, at most every six hours. Official plugins start out on `auto` and third-party ones on `notify`. Plugins set to `auto` are downloaded in the background and used from the next start; `notify` plugins show a notice. `LEWDEV_NO_PLUGIN_UPDATES=1` (or `LEWDEV_NO_UPDATE_CHECK=1`) turns the check off.

### What lewdev checks

- **Official plugins** come from a list (`index.json`) signed with lewdev's release key. lewdev refuses a list with a bad signature or one older than a list it has already seen, and a download whose SHA-256 isn't the one listed.
- **Third-party plugins** come from a repository's GitHub release. If the release has a signed `SHA256SUMS`, lewdev checks it against the public key in the plugin's manifest the first time, keeps that key, and refuses later releases that aren't signed with it. An unsigned plugin still installs; lewdev says so when it does.
- Every plugin has a manifest (`lewdev-plugin.json`) that lists the permissions it uses (running commands in sandboxes, files, terminal sessions, the sandbox companion, storage, agent tools). Plugins run inside lewdev, so install only plugins you trust.

## Plugin commands

A plugin's CLI commands run as `lewdev <plugin> <command>`:

```sh
lewdev tasks add "Fix the flaky auth test" --project WEB --tag ci
lewdev tasks run WEB-14 --agent claude-code
lewdev coding-agents ls
lewdev coding-agents show cnv_… --follow
lewdev git status web /root/app
```

`lewdev <plugin>` on its own lists a plugin's commands.

## Coding agents

Conversations run in the sandbox under `lewdev-sandbox`, a small companion lewdev installs in `/usr/local/lib/lewdev` the first time it's needed. Its daemon drives each agent through the agent's ACP adapter and keeps the conversation's events until lewdev has stored them, so a turn keeps running while lewdev is closed. Before an agent's first conversation in a sandbox, lewdev installs Node.js (unless the sandbox has 22 or newer), the agent's CLI and its adapter, pinned to the versions the plugin was released with. That takes about a minute; **Prepare** on the Agents tab does it ahead of time.

- Conversations are stored on your machine in `<config-dir>/plugin-data/coding-agents/<profile>/conversations.db`, so they stay readable when the sandbox is stopped or deleted. What tools printed is stored as the agent saw it.
- Approvals and questions appear in the conversation with their options. A prompt sent while a turn runs is queued.
- **Open in terminal** continues the same session in the agent's own CLI. Turns taken there aren't stored by lewdev.
- Before each adapter start, `agent-auth` writes the agent's login into the sandbox.

## Tasks and agents

Agents in a sandbox get lewdev's tools through an MCP server (`lewdev-sandbox mcp`): `task_list`, `task_get`, `task_create`, `task_update` and `task_comment`. They see the tasks assigned to their sandbox; they can't delete tasks or mark a task they were given as done (they set it to `in_review`), and they can only change tasks in their sandbox's projects unless you turn on **Agents may change tasks in any project** in the tasks plugin's settings. While lewdev is closed, agents read a snapshot of their tasks, and their changes are queued and applied when lewdev reconnects.

**Run with agent** on a task starts a conversation for it, by default in a new git worktree, moves it to `in_progress`, and to `in_review` with the agent's summary when the first turn finishes.

## Where plugins keep things

| Path (under `~/.config/lewdev`)       | Holds                                            |
| ------------------------------------- | ------------------------------------------------ |
| `plugins/<id>/<version>/`             | Installed plugins                                |
| `plugins.lock.json`                   | What's installed, from where, and its pinned key |
| `plugin-settings/<profile>/<id>.json` | Settings                                         |
| `secrets/<profile>/<id>.json`         | Secret settings, `0600`                          |
| `plugin-data/<id>/<profile>/`         | A plugin's own data, such as its SQLite files    |

## Writing a plugin

A plugin is a folder with a `lewdev-plugin.json` and a JavaScript module whose default export is `definePlugin({...})` from `@lewdev/plugin-api`. The official plugins in [`plugins/`](../plugins) are the examples. While developing:

```sh
lewdev plugin link ./my-plugin
LEWDEV_PLUGIN_DIRS=./my-plugin lewdev   # or load it for one run
```

`@lewdev/plugin-api/testing` has `createTestContext()`, a fake context with sandboxes, settings, secrets and events, for unit tests without a server. To publish, attach `<id>-<version>.tgz` to a GitHub release, with a `SHA256SUMS` and, ideally, its Ed25519 signature `SHA256SUMS.sig`.
