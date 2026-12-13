# lewdev-sandbox: the companion in each sandbox

> Status: Draft · Phase 6 · Updated: 2026-12-13

`lewdev-sandbox` is a small static Go binary that lewdev installs in a sandbox when a feature
needs it (D8). It does three things:

1. **agentd:** prepares a sandbox for an agent (Node, the CLI, the ACP adapter), drives conversations
   over ACP, and keeps each conversation's events on disk until the host has stored them.
2. **Agent tools:** an MCP server that agents (in conversations and in terminals) use to call lewdev
   plugins' tools, such as creating a task.
3. **The outbox:** holds what agents and scripts asked for while lewdev wasn't connected, and hands it
   over when it next connects.

It's a port of legacy `lewbox-agentd` (`~/dev/Archive/legacy/lewbox-gateway/internal/agentd/`,
~6k lines with ~3k of tests against a scripted fake adapter) and follows
`~/dev/Archive/lewbox/plans/agents/agentd.md` closely. What changes is the transport (D9) and the
addition of agent tools and the outbox.

## Why Go, why separate

- A Bun-compiled binary is tens of megabytes; this one is a few, built with `CGO_ENABLED=0` for
  `linux/amd64` and `linux/arm64`.
- The legacy code and its tests are Go, and they encode a dozen findings about both ACP adapters that
  aren't worth relearning.
- It lives in `sandbox/` in this repo, builds in the same release, and its version is lewdev's. The
  two binaries for sandboxes are attached to each lewdev release and covered by the same signed
  `SHA256SUMS`.

## Installing and starting

```
host                                               sandbox
────                                               ───────
exec: cat /usr/local/lib/lewdev/VERSION     ─────▶ missing or ≠ lewdev's version?
download release asset for the sandbox's arch
(verified with SHA256SUMS + signature), cached
in <config-dir>/cache/
files.write part file → chmod → stat → mv    ─────▶ /usr/local/lib/lewdev/lewdev-sandbox-<v>
                                                   symlink lewdev-sandbox → current
PTY session "lewdev-agentd" (bash -lc)       ─────▶ exec lewdev-sandbox agentd serve
                                                   ├─ takes /root/.lewdev/agentd.lock (a second one exits 0)
                                                   ├─ replays each conversation's events.jsonl
                                                   └─ listens on /root/.lewdev/agentd.sock
execStream: lewdev-sandbox channel           ─────▶ relays channel frames between stdio and agentd.sock
```

- **Needs a shell runtime.** WASM and isolate sandboxes answer 501, as the terminal does; features that
  need the companion say so instead of failing later.
- **Login shell**, so the environment from credentials is current (legacy lesson: without it Claude says
  "Authentication required").
- **Session names aren't unique** in AerolVM (legacy lesson), so the host checks for a running
  `lewdev-agentd` session before creating one, as Open terminal already finds the newest `lewdev`.
- **After a sandbox restart** processes are gone. The first command that needs agentd starts it, and it
  marks turns the stop interrupted as `interrupted`.
- **Upgrades:** the channel's `hello` names the build. A different build that's idle gets `upgrade`, exits,
  and the next command starts the new one. A busy one is upgraded when next idle.

## The channel (D9)

The host opens one `execStream` per connected sandbox running `lewdev-sandbox channel`, which relays
newline-delimited JSON frames between its stdio and `agentd.sock`. Nothing in the sandbox dials out to
your machine, and no port is exposed.

- **Frames** are legacy's channel frames (`hello`, `welcome`, `command`, `result`, `events`, `ack`,
  `upgrade`) plus `tool.call` / `tool.result` (agent tools) and `outbox` / `outbox.ack`.
- **Writes before the stream opens are dropped by the SDK,** as `ssh-proxy` found: the host waits for
  `hello` before sending anything. Reuse `ssh-proxy`'s buffering helper.
- **Disconnects are normal.** agentd's `events.jsonl` is the source of truth; on `welcome` it resends
  everything after the host's `acked` position. Commands are idempotent by their arguments.
- **More than one host** (TUI and `serve` both running) means more than one channel; agentd fans events
  out to each, and the outbox is handed to whichever acknowledges first (entries are idempotent).
- **Activity.** Legacy found that a quiet stream doesn't count as sandbox activity, while polling does.
  The host doesn't poll to keep a sandbox awake; see [Open questions](#open-questions).
- **Later:** a dial-home WebSocket carrying the same frames, for hosted `serve`.

## Agent tools

Plugins declare tools that agents can call (see [plugins.md](plugins.md#contribution-points)):

```ts
agentTools: [{
  name: "task_create",
  description: "Create a lewdev task. Use for follow-up work you find but shouldn't do now.",
  input: { type: "object", properties: { title: {…}, body: {…}, tags: {…}, project: {…} }, required: ["title"] },
  offline: "queue",          // "queue": accepted into the outbox; "cache": answered from the last snapshot; "fail"
  run: async (ctx, input, caller) => ({ id, number }),
}]
```

- **The MCP server** is `lewdev-sandbox mcp` (stdio). It lists the tools from
  `/root/.lewdev/tools.json`, which the host writes on each connection, so the list is there even when
  the host isn't.
- **When connected,** a call goes up the channel as `tool.call` and the plugin's `run` answers it.
  `caller` says which sandbox, conversation and agent made it; plugins record it (a task created by an
  agent says so).
- **When not connected:** `queue` tools append to `/root/.lewdev/outbox.jsonl` with a client-made
  ULID and answer `{ queued: true, id }`; `cache` tools answer from files the plugin wrote into
  `/root/.lewdev/cache/<plugin>/` on the last sync, marked with when that was; `fail` tools say lewdev
  isn't connected.
- **For people and scripts:** `lewdev-sandbox tools call task_create '{"title":"…"}'` and friendly
  wrappers that plugins register (`lewdev-sandbox tasks add "Fix flaky test" --tag ci`).
- **How agents find it:** conversations pass it as an ACP `mcp_servers` entry; Open in terminal sessions
  start the CLI with it on the command line (`claude --mcp-config /root/.lewdev/mcp.json`,
  `codex -c mcp_servers.lewdev.command=…`). lewdev never edits the agents' own config files for this.

## Files on disk

```
/usr/local/lib/lewdev/lewdev-sandbox-<v>      the binary (lewdev-sandbox → current)
/usr/local/lib/lewdev/node-<v>/               Node, when the image's is missing or too old
/usr/local/lib/lewdev/agents/<agent>/<v>/     agent CLIs (npm --prefix, pinned)
/usr/local/lib/lewdev/acp/<adapter>/<v>/      ACP adapters (npm --omit=optional --prefix, pinned)
/root/.lewdev/agentd.lock | agentd.sock | agentd.log
/root/.lewdev/conversations/<cnv>/conversation.json  agent, session id, directory, settings, queue; no secrets
/root/.lewdev/conversations/<cnv>/events.jsonl       numbered events; acked ones pruned after a day
/root/.lewdev/conversations/<cnv>/adapter.log
/root/.lewdev/tools.json | mcp.json           tool list and MCP config, written by the host
/root/.lewdev/outbox.jsonl                    queued tool calls, removed once acknowledged
/root/.lewdev/cache/<plugin>/                 read snapshots plugins push (assigned tasks)
/run/lewdev/env                               credentials env (memory only, never in a snapshot)
```

## Testing

- Port the legacy tests and the scripted fake adapter as they are, then the channel over a pipe instead
  of a WebSocket.
- Host side: the channel client against an in-process fake companion; reconnect and replay; two hosts;
  outbox idempotency.
- One opt-in end-to-end suite against a real sandbox, like agent-auth's `make e2e-lewbox`.

## Open questions

1. **Staying awake.** A turn can take an hour while lewdev is closed. Options: the host raises
   the sandbox's idle timeout when a turn starts and restores it when the turn's end reaches it (but a
   closed lewdev can't restore it); or the companion's activity counts once AerolVM fixes the
   stream-activity bug; or long turns need lewdev open until that's fixed. Which does AerolVM support today?
2. **Preparing takes time.** About 30 s and 60 MB plus the CLI the first time an agent is used in a
   sandbox (legacy). [agents.md](agents.md#preparing-a-sandbox) adds a Prepare action; is a sandbox
   template with everything preinstalled worth publishing too?
