# Coding agents

> Status: Draft · Phase 5 · Plugins: `coding-agents` (requires `agent-auth`) · Updated: 2026-12-13

lewdev is the client and the agents' CLIs are engines (D10). A conversation with Claude Code, Codex or
OpenCode is driven by agentd in the sandbox through the agent's **ACP adapter**, shown in lewdev's own
chat UI (TUI and web), and **stored on your machine** (D14). That means:

- the same conversation looks the same in the TUI, the web and the CLI;
- history stays readable when the sandbox is stopped or deleted;
- the web UI can do more than a terminal can: search across conversations, diffs, approvals as buttons;
- an agent that isn't installed in a sandbox is installed when it's first needed.

The agent's own CLI in a terminal is still there as an escape hatch that resumes the same session
([Open in terminal](#open-in-terminal)).

## Dependencies

```json
{
  "id": "coding-agents",
  "requires": { "agent-auth": "^1" },
  "uses": { "tasks": "^1", "git": "^1" }
}
```

- **agent-auth is required.** An agent without a login can't do anything, and lewdev never handles sign-ins
  itself. Installing coding-agents installs agent-auth ([distribution.md](distribution.md#dependencies)),
  and the Agents tab points to agent-auth's settings until it's configured.
- **lewdev-sandbox is required** in each sandbox that runs an agent: it's agentd
  ([sandbox-companion.md](sandbox-companion.md)). The host installs it on demand.
- **tasks and git are optional:** with them, a conversation can be linked to a task and run in a worktree.

## Preparing a sandbox

A sandbox may have none of the pieces. Before an agent's first conversation in a sandbox, agentd makes
sure of each, in order:

| Piece           | Where it goes                               | How                                                                                                                                                                   |
| --------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js (22+)   | `/usr/local/lib/lewdev/node-<v>/`           | Uses the sandbox's own if it's new enough; otherwise downloads the pinned official tarball and checks its SHA-256 from the spec                                       |
| The agent's CLI | `/usr/local/lib/lewdev/agents/<agent>/<v>/` | `npm install --prefix …` the pinned package; never `-g`, never the user's own installs                                                                                |
| The ACP adapter | `/usr/local/lib/lewdev/acp/<adapter>/<v>/`  | `npm install --omit=optional --prefix …` the pinned package (legacy: 57 MB instead of 756 MB, because `CLAUDE_CODE_EXECUTABLE` / `CODEX_PATH` point at the CLI above) |

- **Versions come from the plugin's specs** and go to agentd with each command, so a new CLI or adapter is
  a plugin release. agentd installs the new version beside the old one and switches when no conversation
  is using the old one.
- **Status per sandbox and agent:** `missing`, `installing` (with progress), `ready`, `failed` (with the
  end of the install log). The Agents tab shows it; a **Prepare** action does it ahead of time (about 30 s
  the first time).
- **One install at a time** per piece, under a lock, so two first conversations install once.
- **Templates:** a sandbox template with the pieces already at those paths skips this; agentd's version
  checks make that safe.

## Agent specs

One spec per agent, in the plugin. The ACP parts are legacy's (`~/dev/Archive/lewbox/plans/agents/agentd.md`
§ Agents).

|                      | `claude-code`                                    | `codex`                                                             | `opencode`                     |
| -------------------- | ------------------------------------------------ | ------------------------------------------------------------------- | ------------------------------ |
| CLI                  | `@anthropic-ai/claude-code` (pinned)             | `@openai/codex` (pinned)                                            | pinned release                 |
| Adapter              | `@agentclientprotocol/claude-agent-acp` (pinned) | `@agentclientprotocol/codex-acp` (pinned) + agentd's Codex stand-in | `opencode acp` (built in)      |
| Env                  | `CLAUDE_CODE_EXECUTABLE`, `IS_SANDBOX=1`         | `CODEX_PATH`                                                        |                                |
| Credentials          | `credentials.pull("claude-code")`                | `credentials.pull("codex")`                                         | `credentials.pull("opencode")` |
| Modes                | default, accept edits, plan, auto, bypass        | bypass, plan                                                        |                                |
| Resume in a terminal | `claude --resume <session>`                      | `codex resume <thread>`                                             | `opencode --session <id>`      |

Legacy rules carry over: never call ACP `authenticate` or `logout`; drop `ANTHROPIC_API_KEY` when
`CLAUDE_CODE_OAUTH_TOKEN` is set; start adapters in a login shell; start one Codex conversation at a time
per sandbox until the `~/.codex` SQLite race is handled.

## Credentials (D12)

The `agent-auth` plugin:

- **Settings per profile:** agent-auth's URL, a profile token (`secret`), the agent-auth profile id, and
  `autoSync`.
- **Provides `credentials`:** `pull(sandbox, agent, { home: "/root" }) → { files, env, refreshBy }`,
  calling `POST /v1/pull`.
- **Writes** files with their modes (`0600`), merging the JSON ones agent-auth marks as merge. Env goes to
  `/run/lewdev/env`, sourced by login shells from `/etc/profile.d/lewdev.sh`, so it's in memory only.
- **Before every adapter start** (the `agent.beforeStart` hook), so a login is never stale, and on
  `sandbox.created` when `autoSync` is on. A "Sync credentials" action does it by hand.
- **Refresh:** while lewdev is connected, it pulls again before `refreshBy` for sandboxes with an open
  conversation. agent-auth refreshes ChatGPT logins itself and never hands out the refresh token.
- **Nothing is cached on your machine.** Pulled values go straight into the sandbox.

## Conversations (D14)

Shapes come from the legacy plans, which were refined against two real clients:
`~/dev/Archive/lewbox/plans/agents/conversations.md`, `turns-and-events.md`, `storage-and-uploads.md` and
`approvals-and-questions.md`.

- **Conversation:** sandbox, agent, `agent_session_id` (Claude's session, Codex's thread), directory,
  worktree, model, mode, instructions, title, status (`idle`, `running`, `waiting`, `interrupted`, `closed`),
  usage, linked task, who started it.
- **Turn:** a prompt and everything the agent did until `finished`, with its stop reason.
- **Events:** numbered within the conversation: `started`, `reasoning`, `text`, `tool_call`, `tool_output`,
  `plan`, `approval_request`, `question`, `answered`, `title`, `mode`, `usage`, `finished`, `error`, `raw`
  (anything unmapped, so nothing is hidden). Sub-agent events carry `parent_call_id`.
- **Chunks:** what's stored of a turn: events merged (a run of text, a tool call's last state), never a row
  per token, each capped at 64 KB except the agent's own words. Legacy sizes: 2 to 37 KB of events per
  small turn.

### Where they live

```
sandbox: agentd ── events.jsonl (numbered, the source of truth until stored)
            │ channel (execStream)
host:    coding-agents ── conversations.db (SQLite, per profile)  ── acks ──▶ agentd
            │ live events, then chunks
         views (TUI in-process, web over WebSocket): any number of followers, no extra load on the sandbox
```

- **Storage:** `<config-dir>/plugin-data/coding-agents/<profile>/conversations.db`, `0600`, WAL. Behind a
  `ConversationStore` interface, like tasks, so multi-user `serve` can move it to a server.
- **Sync:** agentd sends events as they happen; the host stores them and acks. While lewdev is closed,
  events wait in the sandbox; on reconnect agentd resends everything after the last ack. agentd prunes
  acked events after a day; the agent's own transcript (`~/.claude/projects/…`, `~/.codex/sessions/…`) stays,
  because it's how a session resumes.
- **Following** is served from the host, never by a stream per viewer into the sandbox (legacy's main
  problem). A finished turn replays with the sandbox stopped.
- **Before a sandbox is deleted** (`sandbox.beforeDelete`), the host pulls anything not yet stored. If it
  can't reach the sandbox, the delete confirmation says how much of which conversations would be lost.
- **Interrupted turns:** a sandbox stop ends any open turn `interrupted` as soon as the host notices, not
  when the sandbox next starts.
- **Secrets:** a conversation's env and MCP server settings are never stored in the database; a tool call's
  output is stored as the agent saw it, so a secret the agent printed is stored. The UI says so.

## The chat UI

- **Agents tab on a sandbox:** conversations with agent, title, status, last activity, linked task; the
  preparation status per agent; `n` new conversation, `enter` open, `c` cancel turn, `x` delete (confirm).
- **A conversation:** a `TranscriptView` ([views.md](views.md)): messages, reasoning (collapsed), tool calls
  as cards with their diffs, the plan, approvals and questions inline with their options, usage. A prompt
  box: send, queue, or steer into the running turn. Mode and model switchers.
- **Agents home tab:** every conversation across sandboxes, including deleted ones, with search over
  stored text.
- **Web:** the same view, drawn richer: side-by-side diffs, file links that open the Files tab, a
  conversation list beside the chat. This is where central storage pays off.
- **CLI:** `lewdev agents new <sandbox> --agent claude-code "prompt"`, `lewdev agents ls`,
  `lewdev agents show <cnv> [--follow]`, `lewdev agents send <cnv> "prompt"`, `lewdev agents cancel <cnv>`.

## Open in terminal

For what the chat can't do yet (a slash command the adapter hides, a TUI-only feature):

- Runs the agent's resume command for the conversation's `agent_session_id` in a PTY session
  `agent-<agent>-<n>`, in the same directory, with the same credentials and lewdev's MCP tools.
- agentd closes the conversation's adapter first, because one session can't be driven from two places.
  The conversation shows "Continued in a terminal".
- Turns taken in the terminal don't go through ACP, so they aren't stored as events. **Later:** when the
  terminal session ends, import them from the agent's own transcript file, so the history has no gap.
- Back in the chat, the adapter resumes the session with everything the terminal added.

## Provides `agents`

```ts
interface AgentsService {
  start(sandbox, { agent, prompt, directory, mode, model, task?, worktree?, instructions? }): Promise<ConversationRef>;
  send(conversation, prompt, { queue?, steer? }): Promise<void>;
  get(conversation): Promise<Conversation>;
  list(filter): Promise<Conversation[]>;
  cancel(conversation): Promise<void>;
  on(event: "conversation.updated" | "turn.finished", handler): Unsubscribe;
}
```

Tasks uses it for "Run with agent"; git can use it for "Write commit message".

## Open questions

1. **Credentials in snapshots.** Pulled files live in `~/.claude` and `~/.codex`, so a snapshot carries
   them. Options: a `snapshot.before` hook that removes them and a `snapshot.after` that writes them back,
   or links from `~` into `/run/lewdev/creds/`, if each CLI follows them. The second is cleaner; it needs
   checking per CLI.
2. **Long offline turns and `refreshBy`.** A Codex access token can expire while lewdev is closed.
   Accept it, or let agentd pull directly with a sandbox-scoped agent-auth token?
3. **Continuing in another sandbox.** The agent's transcript is in the old sandbox. With the whole history
   stored, a new session could start from a summary of it. Worth doing, or out of scope?
4. **Retention.** Keep conversations forever, or prune by age or size per profile?
5. **Node in the sandbox.** Download Node in the sandbox (needs egress to nodejs.org), or have the host
   download it once and upload it (no egress needed, slower)?
