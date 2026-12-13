import { readJsonFile, writePrivateJson } from "./files.js";

export type UpdatePolicy = "auto" | "notify" | "off";

/**
 * Where a plugin came from:
 * - `official`: the signed official index
 * - `gh:owner/repo`: a third-party repository's releases
 * - `link:/abs/path`: a local folder loaded in place, never updated
 * - `file:/abs/path`: a local archive or folder copied in, never updated
 */
export interface LockEntry {
  source: string;
  version: string;
  /** The version kept on disk for rollback. */
  previous?: string;
  sha256?: string;
  /** Pinned third-party key (base64 SPKI), trust on first use. */
  publicKey?: string;
  signed?: boolean;
  enabled: boolean;
  updates: UpdatePolicy;
  /** A downloaded, verified version that becomes current on the next start. */
  staged?: { version: string; sha256: string };
  installedAt: string;
}

export interface LockFile {
  version: 1;
  plugins: Record<string, LockEntry>;
}

export function emptyLock(): LockFile {
  return { version: 1, plugins: {} };
}

export async function readLock(path: string): Promise<LockFile> {
  const raw = await readJsonFile<Partial<LockFile> | null>(path, null);
  if (!raw || typeof raw !== "object" || typeof raw.plugins !== "object" || !raw.plugins) {
    return emptyLock();
  }
  return { version: 1, plugins: raw.plugins };
}

export async function writeLock(path: string, lock: LockFile): Promise<void> {
  await writePrivateJson(path, lock);
}

export function isLinked(entry: LockEntry): boolean {
  return entry.source.startsWith("link:");
}

export function linkPath(entry: LockEntry): string | null {
  return isLinked(entry) ? entry.source.slice("link:".length) : null;
}
