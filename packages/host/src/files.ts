import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { ensurePrivateDir, getConfigDir } from "@lewdev/core";

type Env = Record<string, string | undefined>;

/** Where the host keeps plugin state, under lewdev's config directory. */
export interface HostPaths {
  configDir: string;
  lockFile: string;
  pluginsDir: string;
  dataDir: string;
  secretsDir: string;
  settingsDir: string;
  logsDir: string;
  cacheDir: string;
  updateCache: string;
}

export function hostPaths(env: Env = process.env): HostPaths {
  const configDir = getConfigDir(env);
  return {
    configDir,
    lockFile: join(configDir, "plugins.lock.json"),
    pluginsDir: join(configDir, "plugins"),
    dataDir: join(configDir, "plugin-data"),
    secretsDir: join(configDir, "secrets"),
    settingsDir: join(configDir, "plugin-settings"),
    logsDir: join(configDir, "logs"),
    cacheDir: join(configDir, "cache"),
    updateCache: join(configDir, "update-cache.json"),
  };
}

/** Writes a file atomically with mode 0600, making private parent directories. */
export async function writePrivateFile(path: string, contents: string | Uint8Array): Promise<void> {
  await ensurePrivateDir(dirname(path));
  const tmpPath = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmpPath, contents, { mode: 0o600 });
    if (process.platform !== "win32") {
      await chmod(tmpPath, 0o600);
    }
    await rename(tmpPath, path);
  } catch (error) {
    await rm(tmpPath, { force: true });
    throw error;
  }
}

export async function writePrivateJson(path: string, value: unknown): Promise<void> {
  await writePrivateFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Reads JSON, returning `fallback` when the file doesn't exist. */
export async function readJsonFile<T>(path: string, fallback: T): Promise<T> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return fallback;
    }
    throw error;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${path} is not valid JSON.`);
  }
}

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Plugin ids and profile names become path segments; refuse anything else. */
export function safeSegment(value: string, what: string): string {
  if (!SAFE_SEGMENT.test(value)) {
    throw new Error(`${what} ${JSON.stringify(value)} can't be used as a folder name.`);
  }
  return value;
}
