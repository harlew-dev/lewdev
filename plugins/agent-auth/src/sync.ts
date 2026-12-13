import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

import type { Json, PluginContext } from "@lewdev/plugin-api";

import { type Connection, connection, type PullResponse, pull } from "./client.js";

export const ENV_FILE = "/run/lewdev/env";
export const PROFILE_SCRIPT = "/etc/profile.d/lewdev.sh";
const PROFILE_SCRIPT_BODY = `# Added by lewdev: agent logins for login shells.
[ -r ${ENV_FILE} ] && . ${ENV_FILE}
`;

/** Quotes a value for a POSIX shell. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Merges `export NAME='value'` lines, later values winning, other lines kept. */
export function mergeEnvFile(existing: string, env: Record<string, string>): string {
  const lines = existing.split("\n").filter((line) => line.trim() !== "");
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const match = /^export ([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    const name = match?.[1];
    if (name && name in env) {
      if (!seen.has(name)) {
        out.push(`export ${name}=${shellQuote(env[name] ?? "")}`);
        seen.add(name);
      }
      continue;
    }
    out.push(line);
  }
  for (const [name, value] of Object.entries(env)) {
    if (!seen.has(name)) out.push(`export ${name}=${shellQuote(value)}`);
  }
  return `${out.join("\n")}\n`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep-merges JSON objects; `incoming` wins on conflicts, arrays are replaced. */
export function mergeJson(existing: unknown, incoming: unknown): unknown {
  if (!isObject(existing) || !isObject(incoming)) return incoming;
  const out: Record<string, unknown> = { ...existing };
  for (const [key, value] of Object.entries(incoming)) {
    out[key] = key in existing ? mergeJson(existing[key], value) : value;
  }
  return out;
}

export interface SyncRecord {
  agents: Record<string, { syncedAt: string; refreshBy: string | null; account: string | null }>;
}

async function readRecords(ctx: PluginContext): Promise<Record<string, SyncRecord>> {
  try {
    return JSON.parse(await readFile(join(ctx.storage.dir, "synced.json"), "utf8")) as Record<
      string,
      SyncRecord
    >;
  } catch {
    return {};
  }
}

async function writeRecords(
  ctx: PluginContext,
  records: Record<string, SyncRecord>,
): Promise<void> {
  await mkdir(ctx.storage.dir, { recursive: true, mode: 0o700 });
  await writeFile(join(ctx.storage.dir, "synced.json"), `${JSON.stringify(records, null, 2)}\n`, {
    mode: 0o600,
  });
}

export async function syncRecords(ctx: PluginContext): Promise<Record<string, SyncRecord>> {
  return readRecords(ctx);
}

/** Writes one pulled login into a sandbox: files (with if_missing and JSON merge) and env. */
export async function writePulled(
  ctx: PluginContext,
  sandboxId: string,
  pulled: PullResponse,
): Promise<void> {
  const sandbox = ctx.sandbox(sandboxId);
  for (const file of pulled.files) {
    const exists = await sandbox.files.exists(file.path);
    if (file.if_missing && exists) continue;
    let content = file.value;
    if (file.merge === "json" && exists) {
      try {
        const current = JSON.parse(await sandbox.files.read(file.path)) as Json;
        content = `${JSON.stringify(mergeJson(current, JSON.parse(file.value)), null, 2)}\n`;
      } catch {
        // An unreadable or invalid file is replaced, as agent-auth's client does.
      }
    }
    const dir = file.path.slice(0, file.path.lastIndexOf("/"));
    if (dir) await sandbox.files.mkdir(dir);
    await sandbox.files.write(file.path, content, { mode: Number.parseInt(file.mode, 8) || 0o600 });
  }
  if (pulled.env.length > 0) {
    const env: Record<string, string> = {};
    for (const entry of pulled.env) {
      if (ENV_NAME.test(entry.name)) env[entry.name] = entry.value;
    }
    const existing = (await sandbox.files.exists(ENV_FILE))
      ? await sandbox.files.read(ENV_FILE)
      : "";
    await sandbox.files.mkdir("/run/lewdev");
    await sandbox.files.write(ENV_FILE, mergeEnvFile(existing, env), { mode: 0o600 });
    if (!(await sandbox.files.exists(PROFILE_SCRIPT))) {
      await sandbox.files.write(PROFILE_SCRIPT, PROFILE_SCRIPT_BODY, { mode: 0o644 });
    }
  }
}

export interface SyncResult {
  synced: string[];
  skipped: { agent: string; reason: string }[];
}

/** Pulls each agent's login and writes it into the sandbox. */
export async function syncSandbox(
  ctx: PluginContext,
  sandboxId: string,
  agents: string[],
  conn?: Connection,
): Promise<SyncResult> {
  const resolved = conn ?? (await connection(ctx));
  if (typeof resolved === "string") throw new Error(resolved);
  const records = await readRecords(ctx);
  const record: SyncRecord = records[sandboxId] ?? { agents: {} };
  const result: SyncResult = { synced: [], skipped: [] };
  for (const agent of agents) {
    try {
      const pulled = await pull(ctx, resolved, agent, "/root");
      await writePulled(ctx, sandboxId, pulled);
      record.agents[agent] = {
        syncedAt: new Date().toISOString(),
        refreshBy: pulled.refresh_by,
        account: pulled.account,
      };
      result.synced.push(agent);
    } catch (error) {
      result.skipped.push({
        agent,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  records[sandboxId] = record;
  await writeRecords(ctx, records);
  ctx.events.emit("agent-auth.synced", { sandboxId, agents: result.synced });
  return result;
}

export async function forgetSandbox(ctx: PluginContext, sandboxId: string): Promise<void> {
  const records = await readRecords(ctx);
  if (records[sandboxId]) {
    delete records[sandboxId];
    await writeRecords(ctx, records);
  }
}

/** Sandboxes and agents whose login expires within `withinMs`. */
export function dueForRefresh(
  records: Record<string, SyncRecord>,
  now: number,
  withinMs: number,
): { sandboxId: string; agent: string }[] {
  const due: { sandboxId: string; agent: string }[] = [];
  for (const [sandboxId, record] of Object.entries(records)) {
    for (const [agent, entry] of Object.entries(record.agents)) {
      if (entry.refreshBy && Date.parse(entry.refreshBy) - now < withinMs) {
        due.push({ sandboxId, agent });
      }
    }
  }
  return due;
}
