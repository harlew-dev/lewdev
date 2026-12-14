import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentsService, JsonObject, ListView, StackView } from "@lewdev/plugin-api";
import { createTestContext } from "@lewdev/plugin-api/testing";

import plugin, { tasksFor } from "../src/index.js";
import { SNAPSHOT_FILE, Tasks } from "../src/service.js";
import { TaskStore } from "../src/store.js";
import { ulid } from "../src/ulid.js";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lewdev-tasks-"));
});
afterEach(async () => {
  await plugin.deactivate?.();
  await rm(dir, { recursive: true, force: true });
});

const agent = (sandboxId: string, conversation?: string) => ({
  sandboxId,
  agent: "claude-code",
  ...(conversation ? { conversation } : {}),
});

test("keys, numbering, filters, projects and the database's mode", async () => {
  const store = new TaskStore(dir);
  const web = store.createProject({ key: "web", name: "Web app" });
  expect(web.key).toBe("WEB");
  expect(() => store.createProject({ key: "WEB", name: "Again" })).toThrow("already a project WEB");
  expect(() => store.createProject({ key: "TASK", name: "Inbox" })).toThrow(
    "kept for tasks without a project",
  );

  const a = store.create(
    { title: "Fix flaky auth test", projectId: "WEB", tags: ["CI", "bug", "ci"] },
    { kind: "user" },
  );
  const b = store.create({ title: "Unfiled" }, { kind: "user" });
  const c = store.create({ title: "Second", projectId: web.id, status: "done" }, { kind: "user" });
  expect([a.key, b.key, c.key]).toEqual(["WEB-1", "TASK-1", "WEB-2"]);
  expect(a.tags).toEqual(["bug", "ci"]);
  expect(store.task("web-1")?.id).toBe(a.id);
  expect(store.list({ tag: "ci" }).map((t) => t.key)).toEqual(["WEB-1"]);
  expect(store.list({ project: "WEB", open: true }).map((t) => t.key)).toEqual(["WEB-1"]);
  expect(store.list({ project: "TASK" }).map((t) => t.key)).toEqual(["TASK-1"]);
  expect(store.list({ search: "flaky" })).toHaveLength(1);

  store.deleteProject(web.id, "move");
  expect(store.task(a.id)?.key).toMatch(/^TASK-\d+$/);
  expect(store.projects()).toEqual([]);
  store.close();
  // Windows has no POSIX modes to check.
  if (process.platform !== "win32") {
    expect((await stat(join(dir, "tasks.db"))).mode & 0o777).toBe(0o600);
  }
});

test("changes are operations: idempotent by id, last writer wins per field, with a timeline", () => {
  const store = new TaskStore(dir);
  const task = store.create({ title: "T" }, { kind: "user" }, { at: "2026-12-13T10:00:00.000Z" });
  store.update(
    task.id,
    { status: "in_progress" },
    { kind: "user" },
    { opId: "op1", at: "2026-12-13T10:05:00.000Z" },
  );
  // The same operation again changes nothing.
  expect(
    store.update(task.id, { status: "todo" }, { kind: "user" }, { opId: "op1" }).changed,
  ).toEqual([]);
  // An older change, replayed late, loses to the newer one, field by field.
  const late = store.update(
    task.id,
    { status: "todo", priority: "high" },
    { kind: "agent", sandboxId: "sbx" },
    { opId: "op2", at: "2026-12-13T10:01:00.000Z" },
  );
  expect(late.changed).toEqual(["priority"]);
  expect(late.task).toMatchObject({ status: "in_progress", priority: "high" });
  store.comment(task.id, "Looks good", { kind: "user" });
  const timeline = store.activity(task.id);
  expect(timeline.map((e) => e.field ?? "comment")).toEqual([
    "created",
    "priority",
    "status",
    "comment",
  ]);
  expect(timeline[1]?.actor).toEqual({ kind: "agent", sandboxId: "sbx" });
  expect(() => store.update(task.id, { status: "nope" as never }, { kind: "user" })).toThrow(
    "status must be one of",
  );
  store.close();
});

test("agent tools: create in the backlog, guardrails on projects and done", async () => {
  const t = createTestContext({ storageDir: dir });
  const tasks = new Tasks(t.ctx);
  const web = tasks.store.createProject({ key: "WEB", name: "Web" });
  const api = tasks.store.createProject({ key: "API", name: "API" });
  const mine = tasks.create({
    title: "Mine",
    projectId: web.id,
    sandboxId: "sbx_1",
    conversationId: "cnv_1",
  });
  const other = tasks.create({ title: "Elsewhere", projectId: api.id, sandboxId: "sbx_2" });

  const created = (await tasks.agentCreate(
    { title: "Follow-up", project: "WEB", tags: ["perf"] },
    agent("sbx_1"),
  )) as JsonObject;
  expect(created.key).toBe("WEB-2");
  const stored = tasks.store.require(String(created.key));
  expect(stored).toMatchObject({
    status: "backlog",
    tags: ["agent", "perf"],
    createdBy: { kind: "agent", sandboxId: "sbx_1" },
  });
  await expect(tasks.agentCreate({ title: "X", project: "API" }, agent("sbx_1"))).rejects.toThrow(
    "can't create tasks in API",
  );
  await expect(
    tasks.agentUpdate({ task: other.key, status: "todo" }, agent("sbx_1")),
  ).rejects.toThrow("isn't working on");
  await expect(tasks.agentGet({ task: other.key }, agent("sbx_1"))).rejects.toThrow(
    "isn't working on",
  );
  await expect(
    tasks.agentUpdate({ task: mine.key, status: "done" }, agent("sbx_1", "cnv_1")),
  ).rejects.toThrow("in_review");
  expect(
    await tasks.agentUpdate(
      { task: mine.key, status: "in_review", add_link: { kind: "pr", value: "https://x/pr/1" } },
      agent("sbx_1", "cnv_1"),
    ),
  ).toEqual({
    key: "WEB-1",
    status: "in_review",
  });
  expect(tasks.store.require(mine.id).links).toEqual([{ kind: "pr", value: "https://x/pr/1" }]);
  const listed = (await tasks.agentList({}, agent("sbx_1"))) as JsonObject[];
  expect(listed.map((task) => task.key)).toEqual(["WEB-1"]);

  // With the setting on, any project is fine.
  t.settings.agentsAnyProject = true;
  await tasks.agentComment({ task: other.key, body: "Saw this too" }, agent("sbx_1"));
  expect(tasks.store.activity(other.id).at(-1)?.body).toBe("Saw this too");
  tasks.dispose();
});

test("queued calls replay idempotently with the id and time the agent was given", async () => {
  const t = createTestContext({ storageDir: dir });
  const tasks = new Tasks(t.ctx);
  const queuedId = ulid();
  const caller = { ...agent("sbx_1"), queuedId, queuedAt: "2026-12-13T09:00:00.000Z" };
  const first = (await tasks.agentCreate({ title: "Offline idea" }, caller)) as JsonObject;
  const again = (await tasks.agentCreate({ title: "Offline idea" }, caller)) as JsonObject;
  expect(first.id).toBe(queuedId);
  expect(again).toEqual(first);
  expect(tasks.store.list()).toHaveLength(1);
  expect(tasks.store.require(queuedId).createdAt).toBe("2026-12-13T09:00:00.000Z");

  const comment = { ...agent("sbx_1"), queuedId: ulid() };
  await tasks.agentComment({ task: queuedId, body: "once" }, comment);
  await tasks.agentComment({ task: queuedId, body: "once" }, comment);
  expect(tasks.store.activity(queuedId).filter((e) => e.body === "once")).toHaveLength(1);
  tasks.dispose();
});

test("assigned tasks are written to the sandbox's snapshot", async () => {
  const t = createTestContext({ storageDir: dir });
  const tasks = new Tasks(t.ctx);
  const task = tasks.create({ title: "Ship it", body: "Details", sandboxId: "sbx_1" });
  tasks.create({ title: "Not here", sandboxId: "sbx_2" });
  expect(await tasks.writeSnapshot("sbx_1")).toBe(true);
  const snapshot = t.sandboxState("sbx_1").cache.get(SNAPSHOT_FILE) as JsonObject;
  expect((snapshot.tasks as JsonObject[]).map((entry) => entry.key)).toEqual([task.key]);
  expect((snapshot.tasks as JsonObject[])[0]).toMatchObject({ body: "Details", status: "todo" });
  expect(snapshot.synced_at).toBeString();
  // Changes schedule another write.
  tasks.change(task.id, { status: "in_progress" });
  tasks.scheduleSnapshot("sbx_1", 0);
  await Bun.sleep(20);
  expect(
    (t.sandboxState("sbx_1").cache.get(SNAPSHOT_FILE) as { tasks: JsonObject[] }).tasks[0]?.status,
  ).toBe("in_progress");
  tasks.dispose();
});

test("run with agent, then the first turn's end moves the task on; deleting the sandbox unassigns", async () => {
  const started: { sandboxId: string; input: JsonObject }[] = [];
  const agents: Partial<AgentsService> = {
    agents: () => [{ id: "claude-code", name: "Claude Code" }],
    start: async (sandboxId, input) => {
      started.push({ sandboxId, input: input as unknown as JsonObject });
      return {
        id: "cnv_9",
        sandboxId,
        agent: input.agent,
        title: "",
        status: "running",
        updatedAt: "",
      };
    },
  };
  const t = createTestContext({ storageDir: dir, services: { agents } });
  const tasks = new Tasks(t.ctx);
  const task = tasks.create({ title: "Fix flaky auth test", body: "It fails on CI." });
  await expect(tasks.run(task.key, { agent: "claude-code" })).rejects.toThrow(
    "Assign TASK-1 to a sandbox first",
  );
  const { task: running } = await tasks.run(task.key, {
    agent: "claude-code",
    sandboxId: "sbx_1",
    branch: "task-1-fix",
  });
  expect(started[0]?.input).toMatchObject({
    agent: "claude-code",
    taskId: task.id,
    prompt: "TASK-1: Fix flaky auth test\n\nIt fails on CI.",
    worktree: { branch: "task-1-fix" },
  });
  expect(String(started[0]?.input.instructions)).toContain("task_update");
  expect(running).toMatchObject({
    status: "in_progress",
    sandboxId: "sbx_1",
    conversationId: "cnv_9",
  });
  expect(running.links).toEqual([{ kind: "branch", value: "task-1-fix" }]);

  tasks.turnFinished({ conversationId: "cnv_9", stopReason: "end_turn", text: "Fixed the race." });
  expect(tasks.store.require(task.id).status).toBe("in_review");
  expect(tasks.store.activity(task.id).at(-1)?.body).toBe("Fixed the race.");
  // Later turns leave it alone.
  tasks.turnFinished({ conversationId: "cnv_9", stopReason: "cancelled", text: "" });
  expect(tasks.store.require(task.id).status).toBe("in_review");

  tasks.change(task.id, { status: "in_progress" });
  tasks.sandboxDeleted("sbx_1");
  expect(tasks.store.require(task.id)).toMatchObject({ status: "todo", sandboxId: null });
  tasks.dispose();
});

test("views and the CLI", async () => {
  const t = createTestContext({ storageDir: dir });
  const out: string[] = [];
  const io = {
    stdout: (text: string) => out.push(text),
    stderr: (text: string) => out.push(`ERR ${text}`),
  };
  const command = (name: string) => plugin.commands?.find((c) => c.name === name);
  expect(await command("projects")?.run(t.ctx, ["add", "WEB", "Web", "app"], io)).toBe(0);
  expect(
    await command("add")?.run(t.ctx, ["Fix", "it", "--project", "WEB", "--tag", "ci"], io),
  ).toBe(0);
  expect(out.at(-1)).toBe("WEB-1\n");
  expect(await command("edit")?.run(t.ctx, ["WEB-1", "--status", "nope"], io)).toBe(1);
  expect(out.at(-1)).toContain("status must be one of");
  await command("comment")?.run(t.ctx, ["WEB-1", "first", "note"], io);
  out.length = 0;
  await command("show")?.run(t.ctx, ["WEB-1"], io);
  expect(out.join("")).toContain("You: first note");

  const views = plugin.views ?? [];
  const home = views.find((v) => v.id === "tasks");
  const list = (await home?.render(t.ctx, home.initialState as never, {})) as ListView;
  expect(list.sections?.map((s) => s.title)).toEqual(["To do"]);
  expect(list.sections?.[0]?.items[0]).toMatchObject({
    title: "Fix it",
    cells: ["WEB-1", "ci", ""],
  });

  const page = views.find((v) => v.id === "task");
  const stack = (await page?.render(t.ctx, undefined as never, { task: "WEB-1" })) as StackView;
  expect(stack.children.map((child) => child.type)).toEqual(["detail", "list"]);
  const timeline = stack.children[1] as ListView;
  expect(timeline.items?.[0]?.title).toBe("first note");

  const edit = views.find((v) => v.id === "edit");
  const saved = await edit?.onAction?.save?.(
    t.ctx,
    undefined as never,
    { values: { title: "", status: "todo" } },
    {},
  );
  expect(saved?.state).toEqual({ error: "A task needs a title." });

  // Without coding-agents, Run explains what's missing.
  const run = views.find((v) => v.id === "run");
  const message = (await run?.render(t.ctx, { error: "" } as never, { task: "WEB-1" })) as {
    type: string;
    title: string;
  };
  expect(message).toMatchObject({
    type: "message",
    title: "Running a task needs the coding-agents plugin.",
  });
  expect(tasksFor(t.ctx).store.list()).toHaveLength(1);
});
