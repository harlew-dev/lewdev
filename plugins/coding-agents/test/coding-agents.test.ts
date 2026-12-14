import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentEvent, JsonObject, TranscriptView } from "@lewdev/plugin-api";
import { createTestContext } from "@lewdev/plugin-api/testing";

import { Engine } from "../src/engine.js";
import plugin, { questionFields } from "../src/index.js";
import { CHUNK_CAP, ConversationStore } from "../src/store.js";
import { transcriptEntries, unifiedDiff } from "../src/transcript.js";

let dir = "";
/** Engines setup() made; each holds the database open, so they close before rm. */
const opened: Engine[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lewdev-agents-"));
});
afterEach(async () => {
  for (const engine of opened.splice(0)) engine.dispose();
  await plugin.deactivate?.();
  await rm(dir, { recursive: true, force: true });
});

const at = "2026-12-13T10:00:00.000Z";
const ev = (id: number, type: string, fields: JsonObject = {}, turn = 1): AgentEvent => ({
  id,
  type,
  at,
  turn,
  ...fields,
});

/** A context whose companion answers like agentd. */
function setup() {
  const test = createTestContext({ storageDir: dir });
  const sandbox = test.sandboxState("sbx_1");
  sandbox.companionAnswers.push((request): JsonObject => {
    switch (request.command) {
      case "prepare":
        return {
          ok: true,
          prepare: {
            agent: String((request.spec as JsonObject).agent),
            state: "ready",
            cli_bin: "/usr/local/lib/lewdev/agents/claude/bin/claude",
          },
        };
      case "prompt":
        return {
          ok: true,
          turn: 1,
          conversation: {
            id: String(request.conversation),
            agent: "claude-code",
            state: "running",
            mode: "default",
            agent_session_id: "sess-1",
          },
        };
      default:
        return {
          ok: true,
          conversation: { id: String(request.conversation), state: "idle", mode: "default" },
        };
    }
  });
  const engine = new Engine(test.ctx);
  opened.push(engine);
  return { test, sandbox, engine };
}

test("the store merges streamed text and tool calls into chunks, caps tool output and searches", () => {
  const store = new ConversationStore(dir);
  store.create({
    id: "cnv_a",
    sandboxId: "sbx_1",
    agent: "claude-code",
    directory: "/root",
    mode: "default",
  });
  store.append("cnv_a", [
    ev(1, "started", { prompt: [{ type: "text", text: "fix the flaky test" }], origin: "prompt" }),
    ev(2, "text", { text: "Looking ", message_id: "m1" }),
    ev(3, "text", { text: "now.", message_id: "m1" }),
    ev(4, "tool_call", {
      call_id: "c1",
      title: "Run tests",
      status: "in_progress",
      kind: "execute",
    }),
    ev(5, "tool_output", { call_id: "c1", text: "x".repeat(CHUNK_CAP) }),
    ev(6, "tool_output", { call_id: "c1", text: "more" }),
    ev(7, "tool_call", { call_id: "c1", status: "completed" }),
  ]);
  // Replayed events are skipped.
  expect(store.append("cnv_a", [ev(3, "text", { text: "now.", message_id: "m1" })])).toHaveLength(
    0,
  );
  const chunks = store.chunks("cnv_a");
  expect(chunks.map((c) => c.type)).toEqual(["started", "text", "tool_call", "tool_output"]);
  expect(chunks[1]?.data.text).toBe("Looking now.");
  expect(chunks[2]?.data).toMatchObject({ title: "Run tests", status: "completed" });
  expect(String(chunks[3]?.data.text)).toContain("output cut at 64 KB");
  expect(store.get("cnv_a")?.eventsThrough).toBe(7);
  expect(store.list({ search: "flaky" }).map((c) => c.id)).toEqual(["cnv_a"]);
  expect(store.list({ search: "nothing-like-it" })).toHaveLength(0);
  store.close();
});

test("the database is private to the user", async () => {
  new ConversationStore(dir).close();
  // Windows has no POSIX modes to check.
  if (process.platform !== "win32") {
    expect((await stat(join(dir, "conversations.db"))).mode & 0o777).toBe(0o600);
  }
});

test("diffs are unified and transcripts show tools, plans and approvals", () => {
  const patch = unifiedDiff("a.ts", "one\ntwo\nthree\n", "one\n2\nthree\nfour\n");
  expect(patch).toContain("--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,4 @@");
  expect(patch).toContain("-two\n+2\n three\n+four");
  expect(unifiedDiff("new.ts", "", "hi\n")).toContain("--- /dev/null");

  const store = new ConversationStore(dir);
  store.create({
    id: "cnv_b",
    sandboxId: "sbx_1",
    agent: "claude-code",
    directory: "/root",
    mode: "default",
  });
  store.append("cnv_b", [
    ev(1, "started", { prompt: "edit it", origin: "prompt" }),
    ev(2, "tool_call", {
      call_id: "c1",
      title: "Edit a.ts",
      kind: "edit",
      status: "completed",
      content: [{ type: "diff", path: "a.ts", old_text: "a\n", new_text: "b\n" }],
    }),
    ev(3, "plan", { entries: [{ content: "Step one", status: "completed" }] }),
    ev(4, "approval_request", {
      request: "r1",
      title: "Run rm",
      options: [
        { id: "allow", name: "Allow", kind: "allow_once" },
        { id: "reject", name: "Reject", kind: "reject_once" },
      ],
    }),
  ]);
  let entries = transcriptEntries(store.chunks("cnv_b"));
  expect(entries.map((e) => e.kind)).toEqual(["user", "tool", "plan", "approval"]);
  const tool = entries[1];
  expect(tool?.kind === "tool" && tool.diff?.[0]?.patch).toContain("-a\n+b");
  const approval = entries[3];
  expect(approval?.kind === "approval" && approval.options.map((o) => o.title)).toEqual([
    "Allow",
    "Reject",
    "Decline",
  ]);

  store.append("cnv_b", [ev(5, "answered", { request: "r1", by: "client", option: "allow" })]);
  entries = transcriptEntries(store.chunks("cnv_b"));
  const answered = entries[3];
  expect(answered?.kind === "approval" && answered.answer).toBe("Allow");
  expect(answered?.kind === "approval" && answered.options).toEqual([]);
  store.close();
});

test("starting prepares the agent, runs agent.beforeStart, then prompts agentd", async () => {
  const { test: t, sandbox, engine } = setup();
  const started = await engine.start("sbx_1", {
    agent: "claude-code",
    prompt: "Add a README\nwith details",
  });
  expect(started).toMatchObject({
    sandboxId: "sbx_1",
    agent: "claude-code",
    title: "Add a README",
    status: "running",
  });
  expect(sandbox.companionCommands.map((c) => c.command)).toEqual(["prepare", "prompt"]);
  const spec = sandbox.companionCommands[0]?.spec as JsonObject;
  expect(spec).toMatchObject({
    agent: "claude-code",
    cli: { package: "@anthropic-ai/claude-code" },
  });
  expect(sandbox.companionCommands[1]).toMatchObject({
    conversation: started.id,
    agent: "claude-code",
    directory: "/root",
    mode: "default",
    prompt: "Add a README\nwith details",
  });
  expect(String(sandbox.companionCommands[1]?.message)).toStartWith("msg_");
  expect(t.hooksRun.map((h) => h.name)).toEqual(["agent.beforeStart"]);
  expect(engine.store.get(started.id)?.agentSessionId).toBe("sess-1");

  await expect(
    engine.start("sbx_1", { agent: "codex", prompt: "x", mode: "accept_edits" }),
  ).rejects.toThrow("Codex has no accept_edits mode");
  await expect(engine.start("sbx_1", { agent: "nope", prompt: "x" })).rejects.toThrow(
    "doesn't know an agent",
  );
  engine.dispose();
});

test("followed events move the state on, and a finished turn runs turn.finished", async () => {
  const { test: t, engine } = setup();
  const started = await engine.start("sbx_1", { agent: "claude-code", prompt: "go" });
  t.pushEvents("sbx_1", started.id, [
    ev(1, "started", { prompt: "go", origin: "prompt" }),
    ev(2, "approval_request", { request: "r1", title: "Write file", options: [] }),
  ]);
  expect(engine.store.get(started.id)?.status).toBe("waiting");
  t.pushEvents("sbx_1", started.id, [
    ev(3, "answered", { request: "r1", by: "client" }),
    ev(4, "title", { title: "Writing the README" }),
    ev(5, "text", { text: "Done.", message_id: "m2" }),
    ev(6, "finished", { stop_reason: "end_turn" }),
  ]);
  const conversation = engine.store.get(started.id);
  expect(conversation).toMatchObject({
    status: "idle",
    title: "Writing the README",
    eventsThrough: 6,
  });
  await Bun.sleep(0);
  const finished = t.hooksRun.find((h) => h.name === "turn.finished");
  expect(finished?.payload).toMatchObject({
    conversationId: started.id,
    stopReason: "end_turn",
    text: "Done.",
  });
  expect(t.emitted.some((e) => e.name === "coding-agents.changed")).toBe(true);
  engine.dispose();
});

test("send queues, reply answers, terminal resumes the session, deletion keeps history", async () => {
  const { test: t, sandbox, engine } = setup();
  const started = await engine.start("sbx_1", { agent: "claude-code", prompt: "go" });
  await engine.send(started.id, "and then this");
  expect(sandbox.companionCommands.at(-1)).toMatchObject({
    command: "prompt",
    queue: true,
    agent_session_id: "sess-1",
  });
  await engine.reply(started.id, { request: "r9", option: "allow" });
  expect(sandbox.companionCommands.at(-1)).toMatchObject({
    command: "reply",
    request: "r9",
    option: "allow",
  });

  const target = await engine.openInTerminal(started.id);
  expect(sandbox.companionCommands.at(-1)).toMatchObject({ command: "close" });
  const session = sandbox.sessions.at(-1);
  expect(session?.name).toBe("agent-claude-code-1");
  expect(sandbox.sessionsCreated.at(-1)?.command).toContain("--resume 'sess-1'");
  expect(sandbox.sessionsCreated.at(-1)?.workDir).toBe("/root");
  expect(target.sandboxId).toBe("sbx_1");
  expect(engine.store.get(started.id)?.status).toBe("terminal");
  await expect(engine.send(started.id, "x")).rejects.toThrow("continued in a terminal");
  engine.backToChat(started.id);
  expect(engine.store.get(started.id)?.status).toBe("idle");

  engine.sandboxDeleted("sbx_1");
  expect(engine.store.get(started.id)?.sandboxDeleted).toBe(true);
  await expect(engine.send(started.id, "x")).rejects.toThrow("sandbox was deleted");
  const before = sandbox.companionCommands.length;
  await engine.delete(started.id);
  // The sandbox is gone, so only the local copy is removed.
  expect(sandbox.companionCommands.length).toBe(before);
  expect(engine.store.get(started.id)).toBeNull();
  expect(t.toasts).toEqual([]);
  engine.dispose();
});

test("views: the Agents tab, a transcript and a question's form", async () => {
  const { test: t } = setup();
  const views = plugin.views ?? [];
  const tab = views.find((v) => v.id === "agents");
  const rendered = (await tab?.render(t.ctx, undefined as never, { sandboxId: "sbx_1" })) as {
    type: string;
    sections: { title: string; items: unknown[] }[];
  };
  expect(rendered.type).toBe("list");
  expect(rendered.sections.map((s) => s.title)).toEqual([
    "Conversations",
    "Agents in this sandbox",
  ]);
  expect(rendered.sections[1]?.items).toHaveLength(3);

  const start = views.find((v) => v.id === "new");
  const result = await start?.onAction?.start?.(
    t.ctx,
    undefined as never,
    { values: { agent: "codex", prompt: "hi", directory: "/srv" } },
    { sandboxId: "sbx_1" },
  );
  const conversation = String(result?.navigate?.params?.conversation);
  expect(conversation).toStartWith("cnv_");

  t.pushEvents("sbx_1", conversation, [
    ev(1, "started", { prompt: "hi", origin: "prompt" }),
    ev(2, "question", {
      request: "q1",
      text: "Which port?",
      schema: {
        type: "object",
        properties: { port: { type: "integer", title: "Port" } },
        required: ["port"],
      },
    }),
  ]);
  const page = views.find((v) => v.id === "conversation");
  const view = (await page?.render(t.ctx, undefined as never, { conversation })) as TranscriptView;
  expect(view.type).toBe("transcript");
  expect(view.status?.text).toBe("needs you");
  expect(view.entries.at(-1)).toMatchObject({ kind: "question", text: "Which port?" });
  expect(view.prompt?.placeholder).toContain("Queue");

  expect(
    questionFields({
      type: "object",
      properties: { port: { type: "integer", title: "Port" } },
      required: ["port"],
    }),
  ).toEqual([{ id: "port", label: "Port", required: true, kind: "text", value: "" }]);
  const answer = views.find((v) => v.id === "answer");
  const answered = await answer?.onAction?.submit?.(
    t.ctx,
    undefined as never,
    { values: { port: "8080" } },
    { conversation, request: "q1" },
  );
  expect(answered).toEqual({ back: true });
  const sandbox = t.sandboxState("sbx_1");
  expect(sandbox.companionCommands.at(-1)).toMatchObject({
    command: "reply",
    request: "q1",
    answers: { port: 8080 },
  });
});
