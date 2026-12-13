/**
 * Installs, updates, removes and rolls back plugins, and runs the launch-time
 * update check. Every change goes through the lockfile; the running host
 * picks it up on the next start (`staged` versions are promoted then).
 */
import { randomBytes } from "node:crypto";
import { readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { compareVersions, ensurePrivateDir } from "@lewdev/core";
import type { PluginManifest } from "@lewdev/plugin-api";

import { extractPlugin } from "./archive.js";
import type { PluginAdmin } from "./builtin.js";
import { type HostPaths, hostPaths, readJsonFile, safeSegment, writePrivateJson } from "./files.js";
import { isLinked, type LockEntry, type LockFile, readLock, writeLock } from "./lockfile.js";
import { compatibility, readManifest } from "./manifest.js";
import {
  pluginReleaseMessage,
  Registry,
  RegistryError,
  type ResolvedRelease,
  sha256,
  verifySignature,
} from "./registry.js";

type Env = Record<string, string | undefined>;

export const PLUGIN_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_REQUIRE_DEPTH = 5;

export type InstallSpec =
  | { kind: "official"; id: string }
  | { kind: "github"; repo: string; id: string | null }
  | { kind: "link"; path: string }
  | { kind: "file"; path: string };

function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

/**
 * Reads what the user typed:
 * - `tasks` or `official:tasks`: an official plugin
 * - `gh:owner/repo`, `owner/repo`, `github.com/owner/repo` (optionally `#id`)
 * - `link:./dir` or a path to a folder: loaded in place
 * - a path to a `.tgz`: copied in
 */
export function parseSpec(raw: string, cwd = process.cwd()): InstallSpec {
  const spec = raw.trim();
  if (spec === "") throw new RegistryError("Give a plugin name, owner/repo, or path.");
  if (spec.startsWith("link:")) {
    return { kind: "link", path: resolve(cwd, expandHome(spec.slice(5))) };
  }
  if (spec.startsWith("file:")) {
    return { kind: "file", path: resolve(cwd, expandHome(spec.slice(5))) };
  }
  if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("~") || isAbsolute(spec)) {
    const path = resolve(cwd, expandHome(spec));
    return spec.endsWith(".tgz") ? { kind: "file", path } : { kind: "link", path };
  }
  if (spec.startsWith("official:")) return { kind: "official", id: spec.slice(9) };
  const gh =
    /^(?:gh:|https:\/\/github\.com\/|github\.com\/)?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:#([a-z][a-z0-9-]*))?\/?$/.exec(
      spec,
    );
  if (gh?.[1] && spec.includes("/")) return { kind: "github", repo: gh[1], id: gh[2] ?? null };
  if (/^[a-z][a-z0-9-]{1,39}$/.test(spec)) return { kind: "official", id: spec };
  throw new RegistryError(`Don't know how to install ${JSON.stringify(spec)}.`);
}

interface UpdateCache {
  checkedAt?: string;
  indexGeneratedAt?: string;
  available?: { id: string; current: string; latest: string }[];
}

export interface InstallerOptions {
  version: string;
  env?: Env;
  registry?: Registry;
  cwd?: string;
}

export interface AvailableUpdate {
  id: string;
  current: string;
  latest: string;
}

export class Installer implements PluginAdmin {
  readonly paths: HostPaths;
  readonly registry: Registry;
  readonly #version: string;
  readonly #env: Env;
  readonly #cwd: string;

  constructor(options: InstallerOptions) {
    this.#version = options.version;
    this.#env = options.env ?? process.env;
    this.paths = hostPaths(this.#env);
    this.#cwd = options.cwd ?? process.cwd();
    this.registry =
      options.registry ??
      new Registry({
        ...(this.#env.LEWDEV_PLUGIN_INDEX_URL
          ? { indexUrl: this.#env.LEWDEV_PLUGIN_INDEX_URL }
          : {}),
        ...(this.#env.GITHUB_TOKEN ? { githubToken: this.#env.GITHUB_TOKEN } : {}),
      });
  }

  // ------------------------------------------------------------ helpers

  #dir(id: string, version: string): string {
    return join(
      this.paths.pluginsDir,
      safeSegment(id, "Plugin id"),
      safeSegment(version, "Version"),
    );
  }

  async #lock(): Promise<LockFile> {
    return readLock(this.paths.lockFile);
  }

  async #cache(): Promise<UpdateCache> {
    return readJsonFile<UpdateCache>(this.paths.updateCache, {});
  }

  async #exists(path: string): Promise<boolean> {
    return stat(path).then(
      () => true,
      () => false,
    );
  }

  /** Unpacks an archive into its version folder; returns its manifest. */
  async #unpack(
    id: string | null,
    data: Uint8Array,
  ): Promise<{ manifest: PluginManifest; dir: string }> {
    await ensurePrivateDir(this.paths.pluginsDir);
    const staging = join(this.paths.pluginsDir, `.staging-${randomBytes(6).toString("hex")}`);
    try {
      await extractPlugin(data, staging);
      const manifest = await readManifest(staging);
      if (id && manifest.id !== id) {
        throw new RegistryError(`The archive holds ${manifest.id}, not ${id}.`);
      }
      const problem = compatibility(manifest, this.#version);
      if (problem) throw new RegistryError(`${manifest.id} ${manifest.version}: ${problem.reason}`);
      const dir = this.#dir(manifest.id, manifest.version);
      await ensurePrivateDir(join(this.paths.pluginsDir, manifest.id));
      await rm(dir, { recursive: true, force: true });
      await rename(staging, dir);
      return { manifest, dir };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  /** Checks a deferred signature against the downloaded manifest's key (trust on first use). */
  #verifyFirstUse(release: ResolvedRelease, manifest: PluginManifest): string | undefined {
    if (!release.deferred) return undefined;
    if (!manifest.publicKey) {
      throw new RegistryError(
        `${manifest.id}'s release is signed, but its manifest has no publicKey to check it with.`,
      );
    }
    const ok = verifySignature(
      pluginReleaseMessage(
        manifest.id,
        manifest.version,
        Buffer.from(release.deferred.checksums, "base64"),
      ),
      Buffer.from(release.deferred.signature, "base64"),
      manifest.publicKey,
    );
    if (!ok)
      throw new RegistryError(
        `${manifest.id}'s release signature doesn't match its manifest's key.`,
      );
    return manifest.publicKey;
  }

  async #resolve(source: string, id: string, entry?: LockEntry): Promise<ResolvedRelease> {
    if (source === "official") return this.registry.official(id);
    if (source.startsWith("gh:"))
      return this.registry.github(source.slice(3), id, entry?.publicKey);
    throw new RegistryError(`${id} comes from ${source}, which lewdev doesn't update.`);
  }

  /** Downloads, verifies and unpacks a release; doesn't touch the lockfile. */
  async #fetchRelease(
    source: string,
    id: string | null,
    release: ResolvedRelease,
  ): Promise<{ manifest: PluginManifest; sha: string; publicKey?: string; signed: boolean }> {
    const data = await this.registry.download(release);
    const { manifest, dir } = await this.#unpack(id ?? release.id, data);
    try {
      if (manifest.version !== release.version) {
        throw new RegistryError(
          `${manifest.id}'s manifest says ${manifest.version}, but its release is ${release.version}.`,
        );
      }
      const firstUseKey = source.startsWith("gh:")
        ? this.#verifyFirstUse(release, manifest)
        : undefined;
      return {
        manifest,
        sha: release.sha256,
        signed: release.signed || firstUseKey !== undefined,
        ...(firstUseKey ? { publicKey: firstUseKey } : {}),
      };
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  async #installRequires(
    manifest: PluginManifest,
    lock: LockFile,
    depth: number,
    notes: string[],
  ): Promise<void> {
    for (const required of Object.keys(manifest.requires ?? {})) {
      if (lock.plugins[required]) continue;
      if (depth >= MAX_REQUIRE_DEPTH)
        throw new RegistryError("Plugin requirements nest too deeply.");
      notes.push(await this.#installOfficial(required, lock, depth + 1, notes));
    }
  }

  async #installOfficial(
    id: string,
    lock: LockFile,
    depth: number,
    notes: string[],
  ): Promise<string> {
    const release = await this.registry.official(id);
    const fetched = await this.#fetchRelease("official", id, release);
    await this.#installRequires(fetched.manifest, lock, depth, notes);
    lock.plugins[id] = {
      source: "official",
      version: fetched.manifest.version,
      sha256: fetched.sha,
      signed: true,
      enabled: true,
      updates: "auto",
      installedAt: new Date().toISOString(),
    };
    return `Installed ${fetched.manifest.name} ${fetched.manifest.version}.`;
  }

  // ------------------------------------------------------------ PluginAdmin

  async install(raw: string): Promise<string> {
    const spec = parseSpec(raw, this.#cwd);
    const lock = await this.#lock();
    const notes: string[] = [];
    let message: string;
    switch (spec.kind) {
      case "official": {
        if (lock.plugins[spec.id])
          throw new RegistryError(`${spec.id} is already installed; update it instead.`);
        message = await this.#installOfficial(spec.id, lock, 0, notes);
        break;
      }
      case "github": {
        const release = await this.registry.github(spec.repo, spec.id);
        if (lock.plugins[release.id]) {
          throw new RegistryError(`${release.id} is already installed; update it instead.`);
        }
        const fetched = await this.#fetchRelease(`gh:${spec.repo}`, release.id, release);
        await this.#installRequires(fetched.manifest, lock, 0, notes);
        lock.plugins[fetched.manifest.id] = {
          source: `gh:${spec.repo}`,
          version: fetched.manifest.version,
          sha256: fetched.sha,
          signed: fetched.signed,
          ...(fetched.publicKey ? { publicKey: fetched.publicKey } : {}),
          enabled: true,
          updates: "notify",
          installedAt: new Date().toISOString(),
        };
        message = `Installed ${fetched.manifest.name} ${fetched.manifest.version} from ${spec.repo}${
          fetched.signed ? " (signed)" : " (unsigned)"
        }.`;
        break;
      }
      case "link": {
        const manifest = await readManifest(spec.path);
        const problem = compatibility(manifest, this.#version);
        if (problem) throw new RegistryError(`${manifest.id}: ${problem.reason}`);
        const existing = lock.plugins[manifest.id];
        if (existing && !isLinked(existing)) {
          throw new RegistryError(
            `${manifest.id} is already installed from ${existing.source}; remove it first.`,
          );
        }
        lock.plugins[manifest.id] = {
          source: `link:${spec.path}`,
          version: manifest.version,
          enabled: true,
          updates: "off",
          installedAt: new Date().toISOString(),
        };
        message = `Linked ${manifest.name} from ${spec.path}. It reloads from there on every start.`;
        break;
      }
      case "file": {
        const data = new Uint8Array(await readFile(spec.path));
        const { manifest } = await this.#unpack(null, data);
        const existing = lock.plugins[manifest.id];
        lock.plugins[manifest.id] = {
          source: `file:${spec.path}`,
          version: manifest.version,
          ...(existing && existing.version !== manifest.version
            ? { previous: existing.version }
            : {}),
          sha256: sha256(data),
          enabled: true,
          updates: "off",
          installedAt: new Date().toISOString(),
        };
        message = `Installed ${manifest.name} ${manifest.version} from ${spec.path}.`;
        break;
      }
    }
    await writeLock(this.paths.lockFile, lock);
    return [...notes, message, "Restart lewdev to load it."].join(" ");
  }

  /** Downloads newer versions now; they load on the next start. */
  async update(id?: string): Promise<string> {
    const lock = await this.#lock();
    const ids = id ? [id] : Object.keys(lock.plugins);
    if (id && !lock.plugins[id]) throw new RegistryError(`${id} isn't installed.`);
    const done: string[] = [];
    const failed: string[] = [];
    for (const pluginId of ids) {
      const entry = lock.plugins[pluginId];
      if (!entry || !(entry.source === "official" || entry.source.startsWith("gh:"))) continue;
      try {
        const next = await this.#stage(pluginId, entry);
        if (next) done.push(`${pluginId} ${entry.version} → ${next}`);
      } catch (error) {
        failed.push(`${pluginId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    await writeLock(this.paths.lockFile, lock);
    await this.#forgetAvailable(done.map((line) => line.split(" ")[0] ?? ""));
    if (id && failed.length > 0) throw new RegistryError(failed.join(" "));
    const parts: string[] = [];
    parts.push(
      done.length
        ? `Updated ${done.join(", ")}; restart lewdev to use them.`
        : "Everything is up to date.",
    );
    if (failed.length) parts.push(`Failed: ${failed.join("; ")}`);
    return parts.join(" ");
  }

  /** Downloads a newer version and records it as `staged`. Returns the version, or null. */
  async #stage(id: string, entry: LockEntry): Promise<string | null> {
    const release = await this.#resolve(entry.source, id, entry);
    const current = entry.staged?.version ?? entry.version;
    if (compareVersions(release.version, current) <= 0) return null;
    const fetched = await this.#fetchRelease(entry.source, id, release);
    entry.staged = { version: fetched.manifest.version, sha256: fetched.sha };
    if (fetched.publicKey && !entry.publicKey) entry.publicKey = fetched.publicKey;
    entry.signed = entry.signed || fetched.signed;
    return fetched.manifest.version;
  }

  /** Makes staged versions current; call before the host loads. Keeps one previous version. */
  async promoteStaged(): Promise<string[]> {
    const lock = await this.#lock().catch(() => null);
    if (!lock) return [];
    const promoted: string[] = [];
    for (const [id, entry] of Object.entries(lock.plugins)) {
      if (!entry.staged) continue;
      if (!(await this.#exists(this.#dir(id, entry.staged.version)))) {
        delete entry.staged;
        continue;
      }
      entry.previous = entry.version;
      entry.version = entry.staged.version;
      entry.sha256 = entry.staged.sha256;
      delete entry.staged;
      promoted.push(`${id} ${entry.version}`);
      await this.#prune(id, entry);
    }
    if (promoted.length > 0) await writeLock(this.paths.lockFile, lock);
    return promoted;
  }

  /** Deletes version folders other than the current, previous and staged ones. */
  async #prune(id: string, entry: LockEntry): Promise<void> {
    const keep = new Set([entry.version, entry.previous, entry.staged?.version].filter(Boolean));
    const base = join(this.paths.pluginsDir, safeSegment(id, "Plugin id"));
    const versions = await readdir(base).catch(() => [] as string[]);
    for (const version of versions) {
      if (!keep.has(version)) await rm(join(base, version), { recursive: true, force: true });
    }
  }

  async remove(id: string, deleteData: boolean): Promise<string> {
    const lock = await this.#lock();
    const entry = lock.plugins[id];
    if (!entry) throw new RegistryError(`${id} isn't installed.`);
    const dependents: string[] = [];
    for (const [other, value] of Object.entries(lock.plugins)) {
      if (other === id) continue;
      const dir = isLinked(value) ? value.source.slice(5) : this.#dir(other, value.version);
      const manifest = await readManifest(dir).catch(() => null);
      if (manifest?.requires?.[id] !== undefined) dependents.push(other);
    }
    if (dependents.length > 0) {
      throw new RegistryError(`${dependents.join(", ")} require ${id}; remove them first.`);
    }
    delete lock.plugins[id];
    await writeLock(this.paths.lockFile, lock);
    const segment = safeSegment(id, "Plugin id");
    if (!isLinked(entry))
      await rm(join(this.paths.pluginsDir, segment), { recursive: true, force: true });
    if (deleteData) {
      await rm(join(this.paths.dataDir, segment), { recursive: true, force: true });
      for (const base of [this.paths.settingsDir, this.paths.secretsDir]) {
        for (const profile of await readdir(base).catch(() => [] as string[])) {
          await rm(join(base, profile, `${segment}.json`), { force: true });
        }
      }
    }
    return `Removed ${id}${deleteData ? " and its data" : ""}. Restart lewdev to unload it.`;
  }

  async rollback(id: string): Promise<string> {
    const lock = await this.#lock();
    const entry = lock.plugins[id];
    if (!entry) throw new RegistryError(`${id} isn't installed.`);
    if (!entry.previous) throw new RegistryError(`${id} has no earlier version to go back to.`);
    if (!(await this.#exists(this.#dir(id, entry.previous)))) {
      throw new RegistryError(`${id} ${entry.previous} is no longer on disk.`);
    }
    const current = entry.version;
    entry.version = entry.previous;
    entry.previous = current;
    delete entry.staged;
    delete entry.sha256;
    // Going back by hand shouldn't be undone by the next automatic update.
    if (entry.updates === "auto") entry.updates = "notify";
    await writeLock(this.paths.lockFile, lock);
    return `Rolled ${id} back to ${entry.version}; automatic updates are now notify-only. Restart lewdev to load it.`;
  }

  /** Looks for updates; `auto` plugins are downloaded and staged for the next start. */
  async checkUpdates(options: { force?: boolean } = {}): Promise<AvailableUpdate[]> {
    const cache = await this.#cache();
    if (
      !options.force &&
      cache.checkedAt &&
      Date.now() - Date.parse(cache.checkedAt) < PLUGIN_UPDATE_INTERVAL_MS
    ) {
      return cache.available ?? [];
    }
    const lock = await this.#lock();
    const available: AvailableUpdate[] = [];
    let indexGeneratedAt = cache.indexGeneratedAt;
    for (const [id, entry] of Object.entries(lock.plugins)) {
      if (
        entry.updates === "off" ||
        !(entry.source === "official" || entry.source.startsWith("gh:"))
      )
        continue;
      try {
        if (entry.source === "official") {
          const index = await this.registry.index(cache.indexGeneratedAt);
          indexGeneratedAt = index.generatedAt;
        }
        if (entry.updates === "auto") {
          const staged = await this.#stage(id, entry);
          if (staged) available.push({ id, current: entry.version, latest: staged });
          continue;
        }
        const release = await this.#resolve(entry.source, id, entry);
        if (compareVersions(release.version, entry.version) > 0) {
          available.push({ id, current: entry.version, latest: release.version });
        }
      } catch {
        // One plugin's failed check never blocks the others; the next check retries.
      }
    }
    await writeLock(this.paths.lockFile, lock);
    await writePrivateJson(this.paths.updateCache, {
      checkedAt: new Date().toISOString(),
      ...(indexGeneratedAt ? { indexGeneratedAt } : {}),
      available,
    } satisfies UpdateCache);
    return available;
  }

  async #forgetAvailable(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const cache = await this.#cache();
    if (!cache.available) return;
    cache.available = cache.available.filter((entry) => !ids.includes(entry.id));
    await writePrivateJson(this.paths.updateCache, cache);
  }

  async browse(): Promise<{ id: string; name: string; description: string; version: string }[]> {
    const index = await this.registry.index((await this.#cache()).indexGeneratedAt);
    const latest = new Map<string, (typeof index.plugins)[number]>();
    for (const entry of index.plugins) {
      const seen = latest.get(entry.id);
      if (!seen || compareVersions(entry.version, seen.version) > 0) latest.set(entry.id, entry);
    }
    return [...latest.values()].map(({ id, name, description, version }) => ({
      id,
      name,
      description,
      version,
    }));
  }

  async setUpdates(id: string, policy: LockEntry["updates"]): Promise<void> {
    const lock = await this.#lock();
    const entry = lock.plugins[id];
    if (!entry) throw new RegistryError(`${id} isn't installed.`);
    entry.updates = policy;
    await writeLock(this.paths.lockFile, lock);
  }
}
