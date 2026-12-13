/**
 * Conversations, kept on this machine: one SQLite database per profile in
 * the plugin's storage directory. Events are stored as chunks: a run of the
 * agent's text is one row, a tool call is its latest state, never a row per
 * token.
 */
import { Database } from "bun:sqlite";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";

import type { AgentEvent, Json, JsonObject } from "@lewdev/plugin-api";

/** A tool's output, as kept: anything past it is dropped, with a note. */
export const CHUNK_CAP = 64 * 1024;

export type ConversationStatus =
  | "idle"
  | "running"
  | "waiting"
  | "interrupted"
  | "closed"
  | "terminal";

export interface Conversation {
  id: string;
  sandboxId: string;
  sandboxLabel: string;
  agent: string;
  title: string;
  status: ConversationStatus;
  directory: string;
  mode: string;
  model: string;
  taskId: string | null;
  agentSessionId: string | null;
  worktree: JsonObject | null;
  /** The last event stored: following resumes after it. */
  eventsThrough: number;
  sandboxDeleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Chunk {
  seq: number;
  turn: number;
  type: string;
  at: string;
  data: JsonObject;
}

export interface ConversationFilter {
  sandboxId?: string;
  taskId?: string;
  search?: string;
  limit?: number;
}

type Row = Record<string, string | number | null>;

function toConversation(row: Row): Conversation {
  return {
    id: String(row.id),
    sandboxId: String(row.sandbox_id),
    sandboxLabel: String(row.sandbox_label ?? row.sandbox_id),
    agent: String(row.agent),
    title: String(row.title ?? ""),
    status: String(row.status) as ConversationStatus,
    directory: String(row.directory ?? ""),
    mode: String(row.mode ?? ""),
    model: String(row.model ?? ""),
    taskId: row.task_id === null ? null : String(row.task_id),
    agentSessionId: row.agent_session_id === null ? null : String(row.agent_session_id),
    worktree: row.worktree ? (JSON.parse(String(row.worktree)) as JsonObject) : null,
    eventsThrough: Number(row.events_through ?? 0),
    sandboxDeleted: Number(row.sandbox_deleted ?? 0) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

const COLUMNS: Record<string, string> = {
  sandboxLabel: "sandbox_label",
  title: "title",
  status: "status",
  directory: "directory",
  mode: "mode",
  model: "model",
  taskId: "task_id",
  agentSessionId: "agent_session_id",
  eventsThrough: "events_through",
};

/** What the store does to an event: a key to merge on, or a row of its own. */
function chunkKey(event: AgentEvent): { key: string | null; append: string | null } {
  const turn = event.turn ?? 0;
  switch (event.type) {
    case "text":
    case "reasoning":
      return { key: `${event.type}:${turn}:${String(event.message_id ?? "")}`, append: "text" };
    case "tool_call":
      return { key: `tool:${String(event.call_id ?? event.id)}`, append: null };
    case "tool_output":
      return { key: `output:${String(event.call_id ?? event.id)}`, append: "text" };
    case "plan":
      return { key: `plan:${turn}`, append: null };
    case "usage":
      return { key: `usage:${turn}`, append: null };
    default:
      return { key: null, append: null };
  }
}

function eventData(event: AgentEvent): JsonObject {
  const data: JsonObject = {};
  for (const [key, value] of Object.entries(event)) {
    if (key === "id" || key === "type" || key === "at" || key === "turn" || value === undefined)
      continue;
    data[key] = value as Json;
  }
  return data;
}

function capped(text: string): string {
  if (text.length <= CHUNK_CAP) return text;
  return `${text.slice(0, CHUNK_CAP)}\n… (output cut at ${CHUNK_CAP / 1024} KB)`;
}

export class ConversationStore {
  readonly db: Database;

  constructor(dir: string) {
    const path = join(dir, "conversations.db");
    const fresh = !existsSync(path);
    this.db = new Database(path, { create: true });
    if (fresh) chmodSync(path, 0o600);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        sandbox_id TEXT NOT NULL,
        sandbox_label TEXT,
        agent TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        directory TEXT,
        mode TEXT,
        model TEXT,
        task_id TEXT,
        agent_session_id TEXT,
        worktree TEXT,
        events_through INTEGER NOT NULL DEFAULT 0,
        sandbox_deleted INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversations_sandbox ON conversations (sandbox_id, updated_at);
      CREATE TABLE IF NOT EXISTS chunks (
        conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        key TEXT,
        turn INTEGER NOT NULL,
        type TEXT NOT NULL,
        at TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (conversation_id, seq)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS chunks_key ON chunks (conversation_id, key) WHERE key IS NOT NULL;
    `);
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(path + suffix)) chmodSync(path + suffix, 0o600);
    }
  }

  close(): void {
    this.db.close();
  }

  create(input: {
    id: string;
    sandboxId: string;
    sandboxLabel?: string;
    agent: string;
    title?: string;
    directory: string;
    mode: string;
    model?: string;
    taskId?: string | null;
    worktree?: JsonObject | null;
  }): Conversation {
    const now = new Date().toISOString();
    this.db
      .query(
        `INSERT INTO conversations (id, sandbox_id, sandbox_label, agent, title, status, directory, mode, model, task_id, worktree, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.sandboxId,
        input.sandboxLabel ?? input.sandboxId,
        input.agent,
        input.title ?? "",
        input.directory,
        input.mode,
        input.model ?? "",
        input.taskId ?? null,
        input.worktree ? JSON.stringify(input.worktree) : null,
        now,
        now,
      );
    return this.get(input.id) as Conversation;
  }

  get(id: string): Conversation | null {
    const row = this.db.query("SELECT * FROM conversations WHERE id = ?").get(id) as Row | null;
    return row ? toConversation(row) : null;
  }

  list(filter: ConversationFilter = {}): Conversation[] {
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (filter.sandboxId) {
      where.push("sandbox_id = ?");
      values.push(filter.sandboxId);
    }
    if (filter.taskId) {
      where.push("task_id = ?");
      values.push(filter.taskId);
    }
    if (filter.search) {
      const like = `%${filter.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(
        "(title LIKE ? ESCAPE '\\' OR id IN (SELECT conversation_id FROM chunks WHERE type IN ('text', 'started') AND data LIKE ? ESCAPE '\\'))",
      );
      values.push(like, like);
    }
    const sql = `SELECT * FROM conversations ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC LIMIT ?`;
    values.push(filter.limit ?? 200);
    return (this.db.query(sql).all(...values) as Row[]).map(toConversation);
  }

  update(
    id: string,
    changes: Partial<Omit<Conversation, "id" | "sandboxId" | "agent" | "createdAt">>,
  ): void {
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [key, value] of Object.entries(changes)) {
      if (key === "worktree") {
        sets.push("worktree = ?");
        values.push(value ? JSON.stringify(value) : null);
      } else if (key === "sandboxDeleted") {
        sets.push("sandbox_deleted = ?");
        values.push(value ? 1 : 0);
      } else if (COLUMNS[key]) {
        sets.push(`${COLUMNS[key]} = ?`);
        values.push(value as string | number | null);
      }
    }
    if (sets.length === 0) return;
    sets.push("updated_at = ?");
    values.push(new Date().toISOString());
    this.db.query(`UPDATE conversations SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
  }

  markSandboxDeleted(sandboxId: string): void {
    this.db
      .query(
        "UPDATE conversations SET sandbox_deleted = 1, status = CASE WHEN status IN ('running', 'waiting') THEN 'interrupted' ELSE status END WHERE sandbox_id = ?",
      )
      .run(sandboxId);
  }

  delete(id: string): void {
    this.db.query("DELETE FROM conversations WHERE id = ?").run(id);
  }

  /**
   * Stores events, merging them into chunks, and moves the conversation's
   * events_through on. Events already stored are skipped. Returns the ones
   * that were new.
   */
  append(conversationId: string, events: AgentEvent[]): AgentEvent[] {
    const conversation = this.get(conversationId);
    if (!conversation) return [];
    const fresh = events
      .filter((event) => event.id > conversation.eventsThrough)
      .sort((a, b) => a.id - b.id);
    if (fresh.length === 0) return [];
    const findKey = this.db.query(
      "SELECT seq, data FROM chunks WHERE conversation_id = ? AND key = ?",
    );
    const insert = this.db.query(
      "INSERT INTO chunks (conversation_id, seq, key, turn, type, at, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    const updateData = this.db.query(
      "UPDATE chunks SET data = ?, at = ? WHERE conversation_id = ? AND seq = ?",
    );
    this.db.transaction(() => {
      for (const event of fresh) {
        const at = event.at ?? new Date().toISOString();
        const { key, append } = chunkKey(event);
        const data = eventData(event);
        const existing = key
          ? (findKey.get(conversationId, key) as { seq: number; data: string } | null)
          : null;
        if (existing) {
          const previous = JSON.parse(existing.data) as JsonObject;
          let merged: JsonObject;
          if (append) {
            const text = String(previous[append] ?? "") + String(data[append] ?? "");
            merged = { ...previous, [append]: event.type === "tool_output" ? capped(text) : text };
          } else {
            merged = { ...previous, ...data };
            if (typeof merged.output === "string") merged.output = capped(merged.output);
          }
          updateData.run(JSON.stringify(merged), at, conversationId, existing.seq);
        } else {
          if (event.type === "tool_output" && typeof data.text === "string")
            data.text = capped(data.text);
          insert.run(
            conversationId,
            event.id,
            key,
            event.turn ?? 0,
            event.type,
            at,
            JSON.stringify(data),
          );
        }
      }
      const last = fresh[fresh.length - 1] as AgentEvent;
      this.db
        .query("UPDATE conversations SET events_through = ?, updated_at = ? WHERE id = ?")
        .run(last.id, last.at ?? new Date().toISOString(), conversationId);
    })();
    return fresh;
  }

  chunks(conversationId: string): Chunk[] {
    const rows = this.db
      .query("SELECT seq, turn, type, at, data FROM chunks WHERE conversation_id = ? ORDER BY seq")
      .all(conversationId) as {
      seq: number;
      turn: number;
      type: string;
      at: string;
      data: string;
    }[];
    return rows.map((row) => ({ ...row, data: JSON.parse(row.data) as JsonObject }));
  }
}
