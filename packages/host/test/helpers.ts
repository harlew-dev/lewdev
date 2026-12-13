import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HostApi } from "../src/api.js";
import { type LockFile, writeLock } from "../src/lockfile.js";

export interface TempConfig {
  root: string;
  env: Record<string, string>;
  configDir: string;
  cleanup(): Promise<void>;
}

/** A temporary XDG_CONFIG_HOME; tests never touch the real ~/.config/lewdev. */
export async function tempConfig(): Promise<TempConfig> {
  const root = await mkdtemp(join(tmpdir(), "lewdev-host-"));
  const configDir = join(root, "lewdev");
  await mkdir(configDir, { recursive: true });
  return {
    root,
    env: { XDG_CONFIG_HOME: root },
    configDir,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

export interface FixturePlugin {
  manifest: Record<string, unknown>;
  /** JavaScript source of the plugin's main file. */
  source: string;
}

/** Writes plugins into the config dir's plugins folder and the lockfile. */
export async function installFixtures(
  config: TempConfig,
  plugins: FixturePlugin[],
  options: { disabled?: string[] } = {},
): Promise<void> {
  const lock: LockFile = { version: 1, plugins: {} };
  for (const plugin of plugins) {
    const id = String(plugin.manifest.id);
    const version = String(plugin.manifest.version ?? "1.0.0");
    const dir = join(config.configDir, "plugins", id, version);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "lewdev-plugin.json"),
      JSON.stringify({ main: "index.js", apiVersion: 0, name: id, version, ...plugin.manifest }),
    );
    await writeFile(join(dir, "index.js"), plugin.source);
    lock.plugins[id] = {
      source: "official",
      version,
      enabled: !(options.disabled ?? []).includes(id),
      updates: "auto",
      installedAt: new Date().toISOString(),
    };
  }
  await writeLock(join(config.configDir, "plugins.lock.json"), lock);
}

export interface FakeApiCalls {
  exec: { id: string; command: string }[];
  uploads: { id: string; path: string; data: string }[];
}

/** A fake AerolVM API: records calls, keeps uploaded files in memory. */
export function fakeApi(): { api: HostApi; calls: FakeApiCalls; files: Map<string, string> } {
  const calls: FakeApiCalls = { exec: [], uploads: [] };
  const files = new Map<string, string>();
  const api = {
    listSandboxes: async () => [
      { id: "sbx_1", name: "web", status: "running", image: "base", createdAt: "" },
    ],
    getSandbox: async (id: string) => ({ id, name: "web", status: "running" }),
    exec: async (id: string, command: string) => {
      calls.exec.push({ id, command });
      return { stdout: `ran ${command}`, stderr: "", exitCode: 0, timedOut: false };
    },
    execStream: async () => {
      throw new Error("not in this fake");
    },
    uploadFile: async (id: string, path: string, data: string | Uint8Array) => {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data);
      calls.uploads.push({ id, path, data: text });
      files.set(`${id}:${path}`, text);
    },
    downloadFile: async (id: string, path: string) => {
      const text = files.get(`${id}:${path}`);
      if (text === undefined) throw new Error(`no such file ${path}`);
      return new TextEncoder().encode(text);
    },
    fileExists: async (id: string, path: string) => files.has(`${id}:${path}`),
    makeDir: async () => {},
    deleteFile: async (id: string, path: string) => {
      files.delete(`${id}:${path}`);
    },
    listSessions: async () => [],
    createSession: async (_id: string, input: { name?: string }) => ({
      id: "ses_1",
      name: input.name ?? "s",
      status: "running",
      pty: true,
      createdAt: "",
      argv: [],
      exitCode: 0,
      startedAt: "",
      recording: false,
      bytes: 0,
      attached: 0,
    }),
    deleteSession: async () => {},
    sessionLog: async () => new TextEncoder().encode("log"),
  };
  return { api: api as unknown as HostApi, calls, files };
}
