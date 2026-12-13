/**
 * Tasks, projects and their timeline, in one SQLite database per profile.
 * Every change is an operation applied once by its id; a field keeps the
 * value with the latest `at`, so changes queued offline in a sandbox don't
 * undo newer ones made here.
 */
import { Database } from "bun:sqlite";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";

import type { Json } from "@lewdev/plugin-api";

import { ulid } from "./ulid.js";

export const STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "cancelled",
] as const;
export type Status = (typeof STATUSES)[number];
export const PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const LINK_KINDS = ["branch", "commit", "pr", "url"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** The key of tasks without a project. */
export const INBOX_KEY = "TASK";

export type Actor =
  | { kind: "user" }
  | { kind: "agent"; sandboxId: string; conversationId?: string; agent?: string };

export interface Project {
  id: string;
  key: string;
  name: string;
  repo: string | null;
  defaultSandbox: string | null;
  archived: boolean;
}

export interface Link {
  kind: LinkKind;
  value: string;
}

export interface Task {
  id: string;
  number: number;
  key: string;
  projectId: string | null;
  parentId: string | null;
  title: string;
  body: string;
  status: Status;
  priority: Priority;
  tags: string[];
  sandboxId: string | null;
  conversationId: string | null;
  links: Link[];
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
}

export interface Activity {
  id: string;
  taskId: string;
  actor: Actor;
  field: string | null;
  from: Json;
  to: Json;
  body: string | null;
  at: string;
}

export interface TaskFilter {
  project?: string;
  tag?: string;
  sandboxId?: string;
  status?: Status | Status[];
  createdByAgents?: boolean;
  parentId?: string;
  search?: string;
  /** Leave out done and cancelled tasks. */
  open?: boolean;
}

export interface TaskChanges {
  title?: string;
  body?: string;
  status?: Status;
  priority?: Priority;
  tags?: string[];
  projectId?: string | null;
  parentId?: string | null;
  sandboxId?: string | null;
  conversationId?: string | null;
  links?: Link[];
}

export class TaskError extends Error {}

const FIELDS: Record<keyof TaskChanges, string> = {
  title: "title",
  body: "body",
  status: "status",
  priority: "priority",
  tags: "tags",
  projectId: "project_id",
  parentId: "parent_id",
  sandboxId: "sandbox_id",
  conversationId: "conversation_id",
  links: "links",
};
const JSON_FIELDS = new Set(["tags", "links"]);

type Row = Record<string, string | number | null>;

export function normalizeTags(tags: string[]): string[] {
  return [
    ...new Set(tags.map((tag) => tag.trim().toLowerCase().replace(/\s+/g, "-")).filter(Boolean)),
  ].sort();
}

function check(changes: TaskChanges): void {
  if (changes.title !== undefined && !changes.title.trim())
    throw new TaskError("A task needs a title.");
  if (changes.status !== undefined && !STATUSES.includes(changes.status)) {
    throw new TaskError(`status must be one of ${STATUSES.join(", ")}.`);
  }
  if (changes.priority !== undefined && !PRIORITIES.includes(changes.priority)) {
    throw new TaskError(`priority must be one of ${PRIORITIES.join(", ")}.`);
  }
  for (const link of changes.links ?? []) {
    if (!LINK_KINDS.includes(link.kind) || !link.value) {
      throw new TaskError(`A link needs a kind (${LINK_KINDS.join(", ")}) and a value.`);
    }
  }
}

export class TaskStore {
  readonly db: Database;

  constructor(dir: string) {
    const path = join(dir, "tasks.db");
    const fresh = !existsSync(path);
    this.db = new Database(path, { create: true });
    if (fresh) chmodSync(path, 0o600);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA busy_timeout = 3000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        repo TEXT,
        default_sandbox TEXT,
        archived INTEGER NOT NULL DEFAULT 0,
        next_number INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, next INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        number INTEGER NOT NULL,
        project_id TEXT REFERENCES projects (id),
        parent_id TEXT,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'none',
        tags TEXT NOT NULL DEFAULT '[]',
        sandbox_id TEXT,
        conversation_id TEXT,
        links TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        field_times TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS tasks_project ON tasks (project_id, number);
      CREATE INDEX IF NOT EXISTS tasks_sandbox ON tasks (sandbox_id);
      CREATE TABLE IF NOT EXISTS activity (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        actor TEXT NOT NULL,
        field TEXT,
        from_value TEXT,
        to_value TEXT,
        body TEXT,
        at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS activity_task ON activity (task_id, at);
      CREATE TABLE IF NOT EXISTS ops (id TEXT PRIMARY KEY, at TEXT NOT NULL);
    `);
    this.db.exec("PRAGMA foreign_keys = ON");
  }

  close(): void {
    this.db.close();
  }

  // ------------------------------------------------------------ projects

  #project(row: Row): Project {
    return {
      id: String(row.id),
      key: String(row.key),
      name: String(row.name),
      repo: row.repo === null ? null : String(row.repo),
      defaultSandbox: row.default_sandbox === null ? null : String(row.default_sandbox),
      archived: Number(row.archived) === 1,
    };
  }

  projects(options: { archived?: boolean } = {}): Project[] {
    const rows = this.db
      .query(`SELECT * FROM projects ${options.archived ? "" : "WHERE archived = 0"} ORDER BY key`)
      .all() as Row[];
    return rows.map((row) => this.#project(row));
  }

  project(idOrKey: string): Project | null {
    const row = this.db
      .query("SELECT * FROM projects WHERE id = ? OR key = ?")
      .get(idOrKey, idOrKey.toUpperCase()) as Row | null;
    return row ? this.#project(row) : null;
  }

  createProject(input: {
    key: string;
    name: string;
    repo?: string;
    defaultSandbox?: string;
  }): Project {
    const key = input.key.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{1,9}$/.test(key)) {
      throw new TaskError(
        "A project key is 2 to 10 letters and digits, starting with a letter, like WEB.",
      );
    }
    if (key === INBOX_KEY) throw new TaskError(`${INBOX_KEY} is kept for tasks without a project.`);
    if (!input.name.trim()) throw new TaskError("A project needs a name.");
    if (this.project(key)) throw new TaskError(`There's already a project ${key}.`);
    const id = ulid();
    this.db
      .query("INSERT INTO projects (id, key, name, repo, default_sandbox) VALUES (?, ?, ?, ?, ?)")
      .run(id, key, input.name.trim(), input.repo || null, input.defaultSandbox || null);
    return this.project(id) as Project;
  }

  updateProject(
    id: string,
    changes: {
      name?: string;
      repo?: string | null;
      defaultSandbox?: string | null;
      archived?: boolean;
    },
  ): Project {
    const project = this.project(id);
    if (!project) throw new TaskError(`There's no project ${id}.`);
    this.db
      .query(
        "UPDATE projects SET name = ?, repo = ?, default_sandbox = ?, archived = ? WHERE id = ?",
      )
      .run(
        changes.name?.trim() || project.name,
        changes.repo === undefined ? project.repo : changes.repo || null,
        changes.defaultSandbox === undefined
          ? project.defaultSandbox
          : changes.defaultSandbox || null,
        (changes.archived ?? project.archived) ? 1 : 0,
        project.id,
      );
    return this.project(project.id) as Project;
  }

  /** Deletes a project; its tasks move to the inbox, or are deleted with it. */
  deleteProject(id: string, tasks: "move" | "delete"): void {
    const project = this.project(id);
    if (!project) throw new TaskError(`There's no project ${id}.`);
    this.db.transaction(() => {
      if (tasks === "delete") {
        this.db.query("DELETE FROM tasks WHERE project_id = ?").run(project.id);
      } else {
        for (const row of this.db
          .query("SELECT id FROM tasks WHERE project_id = ?")
          .all(project.id) as Row[]) {
          const number = this.#nextNumber(null);
          this.db
            .query("UPDATE tasks SET project_id = NULL, number = ? WHERE id = ?")
            .run(number, String(row.id));
        }
      }
      this.db.query("DELETE FROM projects WHERE id = ?").run(project.id);
    })();
  }

  // ------------------------------------------------------------ tasks

  #nextNumber(projectId: string | null): number {
    if (projectId) {
      const row = this.db
        .query(
          "UPDATE projects SET next_number = next_number + 1 WHERE id = ? RETURNING next_number - 1 AS n",
        )
        .get(projectId) as { n: number } | null;
      if (!row) throw new TaskError(`There's no project ${projectId}.`);
      return row.n;
    }
    const row = this.db
      .query(
        "INSERT INTO counters (name, next) VALUES ('inbox', 2) ON CONFLICT (name) DO UPDATE SET next = next + 1 RETURNING next - 1 AS n",
      )
      .get() as { n: number };
    return row.n;
  }

  #task(row: Row): Task {
    const projectKey =
      row.project_key === null || row.project_key === undefined
        ? INBOX_KEY
        : String(row.project_key);
    return {
      id: String(row.id),
      number: Number(row.number),
      key: `${projectKey}-${row.number}`,
      projectId: row.project_id === null ? null : String(row.project_id),
      parentId: row.parent_id === null ? null : String(row.parent_id),
      title: String(row.title),
      body: String(row.body ?? ""),
      status: String(row.status) as Status,
      priority: String(row.priority) as Priority,
      tags: JSON.parse(String(row.tags)) as string[],
      sandboxId: row.sandbox_id === null ? null : String(row.sandbox_id),
      conversationId: row.conversation_id === null ? null : String(row.conversation_id),
      links: JSON.parse(String(row.links)) as Link[],
      createdBy: JSON.parse(String(row.created_by)) as Actor,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  /** A task by id or key (WEB-14, TASK-3). */
  task(idOrKey: string): Task | null {
    const match = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(idOrKey.trim());
    let row: Row | null;
    if (match) {
      const key = (match[1] as string).toUpperCase();
      const number = Number(match[2]);
      row =
        key === INBOX_KEY
          ? (this.db
              .query(
                "SELECT t.*, NULL AS project_key FROM tasks t WHERE t.project_id IS NULL AND t.number = ?",
              )
              .get(number) as Row | null)
          : (this.db
              .query(
                "SELECT t.*, p.key AS project_key FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.key = ? AND t.number = ?",
              )
              .get(key, number) as Row | null);
    } else {
      row = this.db
        .query(
          "SELECT t.*, p.key AS project_key FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE t.id = ?",
        )
        .get(idOrKey) as Row | null;
    }
    return row ? this.#task(row) : null;
  }

  require(idOrKey: string): Task {
    const task = this.task(idOrKey);
    if (!task) throw new TaskError(`There's no task ${idOrKey}.`);
    return task;
  }

  list(filter: TaskFilter = {}): Task[] {
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (filter.project) {
      if (filter.project.toUpperCase() === INBOX_KEY) where.push("t.project_id IS NULL");
      else {
        const project = this.project(filter.project);
        if (!project) return [];
        where.push("t.project_id = ?");
        values.push(project.id);
      }
    }
    if (filter.tag) {
      where.push("EXISTS (SELECT 1 FROM json_each(t.tags) WHERE value = ?)");
      values.push(filter.tag.toLowerCase());
    }
    if (filter.sandboxId) {
      where.push("t.sandbox_id = ?");
      values.push(filter.sandboxId);
    }
    if (filter.status) {
      const statuses = Array.isArray(filter.status) ? filter.status : [filter.status];
      where.push(`t.status IN (${statuses.map(() => "?").join(", ")})`);
      values.push(...statuses);
    }
    if (filter.open) where.push("t.status NOT IN ('done', 'cancelled')");
    if (filter.createdByAgents) where.push("json_extract(t.created_by, '$.kind') = 'agent'");
    if (filter.parentId) {
      where.push("t.parent_id = ?");
      values.push(filter.parentId);
    }
    if (filter.search) {
      where.push("(t.title LIKE ? ESCAPE '\\' OR t.body LIKE ? ESCAPE '\\')");
      const like = `%${filter.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      values.push(like, like);
    }
    const rows = this.db
      .query(
        `SELECT t.*, p.key AS project_key FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, t.updated_at DESC`,
      )
      .all(...values) as Row[];
    return rows.map((row) => this.#task(row));
  }

  tags(): string[] {
    const rows = this.db
      .query("SELECT DISTINCT value FROM tasks, json_each(tasks.tags) ORDER BY value")
      .all() as {
      value: string;
    }[];
    return rows.map((row) => row.value);
  }

  /** Runs an operation once: false when its id was applied before. */
  #once(opId: string | undefined, at: string): boolean {
    if (!opId) return true;
    const inserted = this.db
      .query("INSERT OR IGNORE INTO ops (id, at) VALUES (?, ?)")
      .run(opId, at);
    return inserted.changes > 0;
  }

  create(
    input: TaskChanges & { title: string },
    actor: Actor,
    options: { id?: string; opId?: string; at?: string } = {},
  ): Task {
    check(input);
    const at = options.at ?? new Date().toISOString();
    if (options.id) {
      const existing = this.task(options.id);
      if (existing) return existing;
    }
    if (input.projectId) {
      const project = this.project(input.projectId);
      if (!project) throw new TaskError(`There's no project ${input.projectId}.`);
      input.projectId = project.id;
    }
    if (input.parentId) input.parentId = this.require(input.parentId).id;
    const id = options.id ?? ulid();
    this.db.transaction(() => {
      if (!this.#once(options.opId, at)) return;
      const number = this.#nextNumber(input.projectId ?? null);
      this.db
        .query(
          `INSERT INTO tasks (id, number, project_id, parent_id, title, body, status, priority, tags, sandbox_id, conversation_id, links, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          number,
          input.projectId ?? null,
          input.parentId ?? null,
          input.title.trim(),
          input.body ?? "",
          input.status ?? "todo",
          input.priority ?? "none",
          JSON.stringify(normalizeTags(input.tags ?? [])),
          input.sandboxId ?? null,
          input.conversationId ?? null,
          JSON.stringify(input.links ?? []),
          JSON.stringify(actor),
          at,
          at,
        );
      this.#activity(id, actor, "created", null, null, null, at);
    })();
    return this.require(id);
  }

  /**
   * Applies changes to a task. A field changes only if this change is newer
   * than the field's last one, so replayed offline changes don't win over
   * newer ones. Returns the task, and the fields that changed.
   */
  update(
    idOrKey: string,
    changes: TaskChanges,
    actor: Actor,
    options: { opId?: string; at?: string } = {},
  ): { task: Task; changed: (keyof TaskChanges)[] } {
    check(changes);
    const task = this.require(idOrKey);
    const at = options.at ?? new Date().toISOString();
    if (changes.projectId) {
      const project = this.project(changes.projectId);
      if (!project) throw new TaskError(`There's no project ${changes.projectId}.`);
      changes.projectId = project.id;
    }
    if (changes.parentId) {
      const parent = this.require(changes.parentId);
      if (parent.id === task.id) throw new TaskError("A task can't be its own parent.");
      changes.parentId = parent.id;
    }
    if (changes.tags) changes.tags = normalizeTags(changes.tags);
    const changed: (keyof TaskChanges)[] = [];
    this.db.transaction(() => {
      if (!this.#once(options.opId, at)) return;
      const row = this.db.query("SELECT field_times FROM tasks WHERE id = ?").get(task.id) as {
        field_times: string;
      };
      const times = JSON.parse(row.field_times) as Record<string, string>;
      for (const [field, value] of Object.entries(changes) as [keyof TaskChanges, unknown][]) {
        if (value === undefined || !(field in FIELDS)) continue;
        if (times[field] && times[field] > at) continue;
        const before = task[field as keyof Task] as unknown;
        if (JSON.stringify(before ?? null) === JSON.stringify(value ?? null)) continue;
        const column = FIELDS[field];
        const stored = JSON_FIELDS.has(column) ? JSON.stringify(value) : (value as string | null);
        this.db.query(`UPDATE tasks SET ${column} = ? WHERE id = ?`).run(stored, task.id);
        if (field === "projectId") {
          this.db
            .query("UPDATE tasks SET number = ? WHERE id = ?")
            .run(this.#nextNumber((value as string) ?? null), task.id);
        }
        times[field] = at;
        changed.push(field);
        this.#activity(task.id, actor, field, before as Json, value as Json, null, at);
      }
      if (changed.length) {
        this.db
          .query("UPDATE tasks SET field_times = ?, updated_at = MAX(updated_at, ?) WHERE id = ?")
          .run(JSON.stringify(times), at, task.id);
      }
    })();
    return { task: this.require(task.id), changed };
  }

  comment(
    idOrKey: string,
    body: string,
    actor: Actor,
    options: { opId?: string; at?: string } = {},
  ): Activity {
    if (!body.trim()) throw new TaskError("A comment needs some text.");
    const task = this.require(idOrKey);
    const at = options.at ?? new Date().toISOString();
    let id = "";
    this.db.transaction(() => {
      if (!this.#once(options.opId, at)) return;
      id = this.#activity(task.id, actor, null, null, null, body.trim(), at);
      this.db
        .query("UPDATE tasks SET updated_at = MAX(updated_at, ?) WHERE id = ?")
        .run(at, task.id);
    })();
    return (
      this.activity(task.id).find((entry) => entry.id === id) ??
      (this.activity(task.id).at(-1) as Activity)
    );
  }

  delete(idOrKey: string): void {
    const task = this.require(idOrKey);
    this.db.transaction(() => {
      this.db.query("UPDATE tasks SET parent_id = NULL WHERE parent_id = ?").run(task.id);
      this.db.query("DELETE FROM tasks WHERE id = ?").run(task.id);
    })();
  }

  #activity(
    taskId: string,
    actor: Actor,
    field: string | null,
    from: Json,
    to: Json,
    body: string | null,
    at: string,
  ): string {
    const id = ulid();
    this.db
      .query(
        "INSERT INTO activity (id, task_id, actor, field, from_value, to_value, body, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        taskId,
        JSON.stringify(actor),
        field,
        JSON.stringify(from ?? null),
        JSON.stringify(to ?? null),
        body,
        at,
      );
    return id;
  }

  activity(taskId: string, limit = 500): Activity[] {
    const rows = this.db
      .query("SELECT * FROM activity WHERE task_id = ? ORDER BY at, rowid LIMIT ?")
      .all(taskId, limit) as Row[];
    return rows.map((row) => ({
      id: String(row.id),
      taskId: String(row.task_id),
      actor: JSON.parse(String(row.actor)) as Actor,
      field: row.field === null ? null : String(row.field),
      from: JSON.parse(String(row.from_value ?? "null")) as Json,
      to: JSON.parse(String(row.to_value ?? "null")) as Json,
      body: row.body === null ? null : String(row.body),
      at: String(row.at),
    }));
  }
}
