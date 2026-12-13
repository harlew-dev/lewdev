/**
 * The tasks plugin's logic over the store: the snapshot each sandbox gets,
 * the agent tools with their guardrails, and running a task with an agent.
 */
import type {
  AgentsService,
  AgentToolCaller,
  Json,
  JsonObject,
  PluginContext,
  TaskSummary,
  TasksService,
} from "@lewdev/plugin-api";

import {
  type Actor,
  INBOX_KEY,
  type Link,
  LINK_KINDS,
  type LinkKind,
  PRIORITIES,
  type Priority,
  STATUSES,
  type Status,
  type Task,
  type TaskChanges,
  TaskError,
  TaskStore,
} from "./store.js";
import { isUlid } from "./ulid.js";

/** Emitted on ctx.events when tasks change; views watch it. */
export const CHANGED = "tasks.changed";
export const SNAPSHOT_FILE = "tasks/assigned.json";
export const USER: Actor = { kind: "user" };

export function summary(task: Task, projectKey?: string): TaskSummary {
  return {
    id: task.id,
    key: task.key,
    title: task.title,
    status: task.status,
    tags: task.tags,
    ...(projectKey ? { projectKey } : {}),
    ...(task.sandboxId ? { sandboxId: task.sandboxId } : {}),
    ...(task.conversationId ? { conversationId: task.conversationId } : {}),
  };
}

export function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "task"
  );
}

function agentActor(caller: AgentToolCaller): Actor {
  return {
    kind: "agent",
    sandboxId: caller.sandboxId,
    ...(caller.conversation ? { conversationId: caller.conversation } : {}),
    ...(caller.agent ? { agent: caller.agent } : {}),
  };
}

function strings(value: Json | undefined, name: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new TaskError(`${name} must be a list of strings.`);
  }
  return value as string[];
}

function optionalString(value: Json | undefined, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TaskError(`${name} must be a string.`);
  return value;
}

/** The instructions a conversation started for a task gets. */
export function taskInstructions(task: Task): string {
  return [
    `You're working on lewdev task ${task.key}: ${task.title}.`,
    `Report progress with the task_update and task_comment tools (task "${task.key}").`,
    'When you finish, set its status to "in_review" with a short summary comment; the user sets it to done.',
    "If you find unrelated work, create a follow-up task with task_create instead of doing it now.",
  ].join("\n");
}

export class Tasks implements TasksService {
  readonly store: TaskStore;
  readonly #ctx: PluginContext;
  readonly #pendingSnapshots = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(ctx: PluginContext, store?: TaskStore) {
    this.#ctx = ctx;
    this.store = store ?? new TaskStore(ctx.storage.dir);
  }

  dispose(): void {
    for (const timer of this.#pendingSnapshots.values()) clearTimeout(timer);
    this.#pendingSnapshots.clear();
    this.store.close();
  }

  projectKey(task: Task): string {
    return task.key.slice(0, task.key.lastIndexOf("-"));
  }

  // ------------------------------------------------------------ changes, with their side effects

  #changed(sandboxes: (string | null | undefined)[]): void {
    this.#ctx.events.emit(CHANGED, null);
    for (const sandboxId of new Set(sandboxes)) if (sandboxId) this.scheduleSnapshot(sandboxId);
  }

  create(
    input: TaskChanges & { title: string },
    actor: Actor = USER,
    options: { id?: string; opId?: string; at?: string } = {},
  ): Task {
    const task = this.store.create(input, actor, options);
    this.#changed([task.sandboxId]);
    return task;
  }

  change(
    idOrKey: string,
    changes: TaskChanges,
    actor: Actor = USER,
    options: { opId?: string; at?: string } = {},
  ): Task {
    const before = this.store.require(idOrKey);
    const { task, changed } = this.store.update(idOrKey, changes, actor, options);
    if (changed.length) this.#changed([before.sandboxId, task.sandboxId]);
    return task;
  }

  addComment(
    idOrKey: string,
    body: string,
    actor: Actor = USER,
    options: { opId?: string; at?: string } = {},
  ): void {
    const task = this.store.require(idOrKey);
    this.store.comment(task.id, body, actor, options);
    this.#changed([task.sandboxId]);
  }

  remove(idOrKey: string): void {
    const task = this.store.require(idOrKey);
    this.store.delete(task.id);
    this.#changed([task.sandboxId]);
  }

  // ------------------------------------------------------------ TasksService

  async get(idOrKey: string): Promise<TaskSummary | null> {
    const task = this.store.task(idOrKey);
    return task ? summary(task, this.projectKey(task)) : null;
  }

  async update(idOrKey: string, changes: JsonObject, actor?: Json): Promise<TaskSummary> {
    const task = this.change(
      idOrKey,
      this.parseChanges(changes),
      (actor as Actor | undefined) ?? USER,
    );
    return summary(task, this.projectKey(task));
  }

  async comment(idOrKey: string, body: string, actor?: Json): Promise<void> {
    this.addComment(idOrKey, body, (actor as Actor | undefined) ?? USER);
  }

  /** Changes from loose JSON (the CLI, agents, other plugins), checked. */
  parseChanges(input: JsonObject): TaskChanges {
    const changes: TaskChanges = {};
    const title = optionalString(input.title, "title");
    if (title !== undefined) changes.title = title;
    const body = optionalString(input.body, "body");
    if (body !== undefined) changes.body = body;
    const status = optionalString(input.status, "status");
    if (status !== undefined) {
      if (!STATUSES.includes(status as Status))
        throw new TaskError(`status must be one of ${STATUSES.join(", ")}.`);
      changes.status = status as Status;
    }
    const priority = optionalString(input.priority, "priority");
    if (priority !== undefined) {
      if (!PRIORITIES.includes(priority as Priority)) {
        throw new TaskError(`priority must be one of ${PRIORITIES.join(", ")}.`);
      }
      changes.priority = priority as Priority;
    }
    const tags = strings(input.tags, "tags");
    if (tags) changes.tags = tags;
    if (input.links !== undefined && input.links !== null) {
      if (!Array.isArray(input.links))
        throw new TaskError("links must be a list of {kind, value}.");
      changes.links = input.links.map((link) => {
        const entry = (link ?? {}) as JsonObject;
        if (!LINK_KINDS.includes(entry.kind as LinkKind) || typeof entry.value !== "string") {
          throw new TaskError(`Each link needs a kind (${LINK_KINDS.join(", ")}) and a value.`);
        }
        return { kind: entry.kind as LinkKind, value: entry.value };
      });
    }
    return changes;
  }

  // ------------------------------------------------------------ sandbox snapshots

  /** What a sandbox's agents can read while lewdev is away. */
  snapshot(sandboxId: string): JsonObject {
    const tasks = this.store.list({ sandboxId, open: true });
    const projectIds = new Set(tasks.map((task) => task.projectId).filter(Boolean));
    return {
      synced_at: new Date().toISOString(),
      sandbox: sandboxId,
      tasks: tasks.map((task) => ({
        id: task.id,
        key: task.key,
        title: task.title,
        body: task.body,
        status: task.status,
        priority: task.priority,
        tags: task.tags,
        links: task.links as unknown as Json,
        activity: this.store
          .activity(task.id)
          .slice(-10)
          .map((entry) => ({ field: entry.field, to: entry.to, body: entry.body, at: entry.at })),
      })),
      projects: this.store
        .projects()
        .filter((project) => projectIds.has(project.id) || project.defaultSandbox === sandboxId)
        .map((project) => ({ key: project.key, name: project.name })),
      tags: this.store.tags(),
    };
  }

  /** Writes the sandbox's snapshot soon, once for a burst of changes. */
  scheduleSnapshot(sandboxId: string, delayMs = 500): void {
    const existing = this.#pendingSnapshots.get(sandboxId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.#pendingSnapshots.delete(sandboxId);
      void this.writeSnapshot(sandboxId);
    }, delayMs);
    timer.unref?.();
    this.#pendingSnapshots.set(sandboxId, timer);
  }

  async writeSnapshot(sandboxId: string): Promise<boolean> {
    try {
      await this.#ctx
        .sandbox(sandboxId)
        .companion.writeCache(SNAPSHOT_FILE, this.snapshot(sandboxId));
      return true;
    } catch (error) {
      // A stopped sandbox gets it when it next starts.
      this.#ctx.log.info("couldn't write a sandbox's task snapshot", {
        sandboxId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  // ------------------------------------------------------------ agents' guardrails

  /** Projects a sandbox's agents may change: its tasks' projects and those it's the default sandbox of. */
  #projectsFor(sandboxId: string): Set<string | null> {
    const projects = new Set<string | null>();
    for (const task of this.store.list({ sandboxId })) projects.add(task.projectId);
    for (const project of this.store.projects())
      if (project.defaultSandbox === sandboxId) projects.add(project.id);
    // Unfiled tasks are always fair game.
    projects.add(null);
    return projects;
  }

  async #allowedAnywhere(): Promise<boolean> {
    return (await this.#ctx.settings.get()).agentsAnyProject === true;
  }

  async #checkAgentMay(task: Task, caller: AgentToolCaller): Promise<void> {
    if (task.sandboxId === caller.sandboxId) return;
    if (await this.#allowedAnywhere()) return;
    if (!this.#projectsFor(caller.sandboxId).has(task.projectId)) {
      throw new TaskError(
        `${task.key} is in a project this sandbox isn't working on. Ask the user, or create a task instead.`,
      );
    }
  }

  async agentList(input: JsonObject, caller: AgentToolCaller): Promise<Json> {
    const status = optionalString(input.status, "status");
    const tag = optionalString(input.tag, "tag");
    const project = optionalString(input.project, "project");
    const mine = input.all !== true;
    const tasks = this.store.list({
      ...(mine ? { sandboxId: caller.sandboxId } : {}),
      ...(status ? { status: status as Status } : { open: true }),
      ...(tag ? { tag } : {}),
      ...(project ? { project } : {}),
    });
    const allowed =
      mine || (await this.#allowedAnywhere()) ? null : this.#projectsFor(caller.sandboxId);
    return tasks
      .filter((task) => !allowed || allowed.has(task.projectId))
      .slice(0, 100)
      .map((task) => ({
        key: task.key,
        title: task.title,
        status: task.status,
        priority: task.priority,
        tags: task.tags,
      }));
  }

  async agentGet(input: JsonObject, caller: AgentToolCaller): Promise<Json> {
    const task = this.store.require(String(input.task ?? ""));
    await this.#checkAgentMay(task, caller);
    return {
      id: task.id,
      key: task.key,
      title: task.title,
      body: task.body,
      status: task.status,
      priority: task.priority,
      tags: task.tags,
      links: task.links as unknown as Json,
      parent: task.parentId ? (this.store.task(task.parentId)?.key ?? null) : null,
      subtasks: this.store
        .list({ parentId: task.id })
        .map((sub) => ({ key: sub.key, title: sub.title, status: sub.status })),
      activity: this.store
        .activity(task.id)
        .slice(-20)
        .map((entry) => ({
          by: entry.actor.kind === "agent" ? `agent ${entry.actor.agent ?? ""}`.trim() : "user",
          ...(entry.field ? { field: entry.field, to: entry.to } : {}),
          ...(entry.body ? { comment: entry.body } : {}),
          at: entry.at,
        })),
    };
  }

  async agentCreate(input: JsonObject, caller: AgentToolCaller): Promise<Json> {
    const title = optionalString(input.title, "title");
    if (!title?.trim()) throw new TaskError("A task needs a title.");
    const projectKey = optionalString(input.project, "project");
    let projectId: string | null = null;
    if (projectKey && projectKey.toUpperCase() !== INBOX_KEY) {
      const project = this.store.project(projectKey);
      if (!project) throw new TaskError(`There's no project ${projectKey}.`);
      if (
        !(await this.#allowedAnywhere()) &&
        !this.#projectsFor(caller.sandboxId).has(project.id)
      ) {
        throw new TaskError(
          `This sandbox can't create tasks in ${project.key}. Leave out project to file it in the inbox.`,
        );
      }
      projectId = project.id;
    }
    const parentKey = optionalString(input.parent, "parent");
    const changes = this.parseChanges({ ...input, project: null, parent: null });
    const status = changes.status ?? "backlog";
    if (status === "done") throw new TaskError("Agents can't create tasks as done.");
    const id = caller.queuedId && isUlid(caller.queuedId) ? caller.queuedId : undefined;
    const task = this.create(
      {
        ...changes,
        title,
        status,
        projectId,
        ...(parentKey ? { parentId: parentKey } : {}),
        tags: [...(changes.tags ?? []), "agent"],
      },
      agentActor(caller),
      { ...(id ? { id } : {}), ...(caller.queuedAt ? { at: caller.queuedAt } : {}) },
    );
    return { id: task.id, key: task.key };
  }

  async agentUpdate(input: JsonObject, caller: AgentToolCaller): Promise<Json> {
    const task = this.store.require(String(input.task ?? ""));
    await this.#checkAgentMay(task, caller);
    const changes = this.parseChanges(input);
    if (
      changes.status === "done" &&
      caller.conversation &&
      task.conversationId === caller.conversation
    ) {
      throw new TaskError(
        'Set it to "in_review" instead: the user marks tasks they handed you as done.',
      );
    }
    if (input.add_link !== undefined) {
      const link = input.add_link as JsonObject;
      const [parsed] = this.parseChanges({ links: [link] }).links ?? [];
      if (parsed && !task.links.some((l) => l.kind === parsed.kind && l.value === parsed.value)) {
        changes.links = [...(changes.links ?? task.links), parsed as Link];
      }
    }
    const updated = this.change(task.id, changes, agentActor(caller), {
      ...(caller.queuedId ? { opId: caller.queuedId } : {}),
      ...(caller.queuedAt ? { at: caller.queuedAt } : {}),
    });
    return { key: updated.key, status: updated.status };
  }

  async agentComment(input: JsonObject, caller: AgentToolCaller): Promise<Json> {
    const task = this.store.require(String(input.task ?? ""));
    await this.#checkAgentMay(task, caller);
    const body = optionalString(input.body, "body") ?? "";
    this.addComment(task.id, body, agentActor(caller), {
      ...(caller.queuedId ? { opId: caller.queuedId } : {}),
      ...(caller.queuedAt ? { at: caller.queuedAt } : {}),
    });
    return { ok: true };
  }

  // ------------------------------------------------------------ running a task with an agent

  agentsService(): AgentsService | undefined {
    return this.#ctx.services.get<AgentsService>("agents");
  }

  async run(
    idOrKey: string,
    options: { sandboxId?: string; agent: string; branch?: string; directory?: string },
  ): Promise<{ task: Task; conversationId: string }> {
    const agents = this.agentsService();
    if (!agents)
      throw new TaskError(
        "Running a task needs the coding-agents plugin. Install it with: lewdev plugin install coding-agents",
      );
    const task = this.store.require(idOrKey);
    const sandboxId = options.sandboxId || task.sandboxId;
    if (!sandboxId) throw new TaskError(`Assign ${task.key} to a sandbox first, or pick one.`);
    const prompt = [`${task.key}: ${task.title}`, task.body].filter(Boolean).join("\n\n");
    const started = await agents.start(sandboxId, {
      agent: options.agent,
      prompt,
      taskId: task.id,
      instructions: taskInstructions(task),
      ...(options.directory ? { directory: options.directory } : {}),
      ...(options.branch ? { worktree: { branch: options.branch } } : {}),
    });
    const links =
      options.branch && !task.links.some((l) => l.kind === "branch" && l.value === options.branch)
        ? [...task.links, { kind: "branch" as const, value: options.branch }]
        : task.links;
    const updated = this.change(task.id, {
      status: "in_progress",
      sandboxId,
      conversationId: started.id,
      links,
    });
    this.addComment(task.id, `Started a ${options.agent} conversation in ${sandboxId}.`);
    return { task: updated, conversationId: started.id };
  }

  /** A run's first turn ended: in review when it completed, back to todo otherwise. */
  turnFinished(payload: { conversationId: string; stopReason: string; text: string }): void {
    const [task] = this.store
      .list({ status: "in_progress" })
      .filter((candidate) => candidate.conversationId === payload.conversationId);
    if (!task) return;
    if (payload.stopReason === "end_turn") {
      this.change(task.id, { status: "in_review" });
      if (payload.text.trim()) this.addComment(task.id, payload.text.trim().slice(0, 20_000));
    } else {
      this.change(task.id, { status: "todo" });
      this.addComment(task.id, `The agent stopped (${payload.stopReason}) before finishing.`);
    }
  }

  /** The sandbox is gone: its tasks are unassigned; ones in progress go back to todo. */
  sandboxDeleted(sandboxId: string): void {
    for (const task of this.store.list({ sandboxId })) {
      const changes: TaskChanges = { sandboxId: null };
      if (task.status === "in_progress") changes.status = "todo";
      this.change(task.id, changes);
      if (task.status === "in_progress") {
        this.addComment(task.id, `Its sandbox ${sandboxId} was deleted while it was in progress.`);
      }
    }
  }
}
