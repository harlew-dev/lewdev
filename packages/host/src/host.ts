import { mkdirSync } from "node:fs";
import { appendFile, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { describeError, LewdevApi } from "@lewdev/core";
import type {
  ActionContribution,
  AgentTool,
  AgentToolCaller,
  CommandContribution,
  CommandIo,
  CompanionHandle,
  HookName,
  HookPayloads,
  HookResult,
  Json,
  JsonObject,
  PluginContext,
  PluginDefinition,
  PluginManifest,
  SandboxHandle,
  SettingSpec,
  ViewContribution,
  ViewParams,
} from "@lewdev/plugin-api";

import { PLUGIN_HOOKS } from "@lewdev/plugin-api";

import type { HostApi } from "./api.js";
import type { CoreApi, ServerProbe } from "./core-views/api.js";
import { BUILTIN_ID, BUILTIN_MANIFEST, builtinPlugin, type PluginAdmin } from "./builtin.js";
import { EventBus, type HostUi, type Toast, UiHub } from "./events.js";
import { type HostPaths, hostPaths, readJsonFile, safeSegment, writePrivateJson } from "./files.js";
import { isLinked, type LockEntry, linkPath, readLock } from "./lockfile.js";
import { compatibility, readManifest } from "./manifest.js";

type Env = Record<string, string | undefined>;

export const HOOK_TIMEOUT_MS = 10_000;
const ACTIVATE_TIMEOUT_MS = 10_000;

export type PluginState = "active" | "disabled" | "failed";

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description?: string;
  source: string;
  state: PluginState;
  /** Why it's disabled or failed. */
  reason?: string;
  permissions: string[];
  linked: boolean;
}

export interface LoadedPlugin {
  manifest: PluginManifest;
  definition: PluginDefinition;
  dir: string;
  entry: LockEntry;
  ctx: PluginContext;
}

export interface ViewRef {
  pluginId: string;
  viewId: string;
}

export interface RegisteredView extends ViewRef {
  contribution: ViewContribution<never>;
  order: number;
}

export interface RegisteredAction {
  pluginId: string;
  contribution: ActionContribution;
}

export interface CompanionProvider {
  handle(sandboxId: string): CompanionHandle;
  /** Drops a deleted sandbox's companion. */
  forget?(sandboxId: string): void;
  /** Closes every channel; sandboxes keep their daemons. */
  dispose?(): void;
}

export interface HostOptions {
  /** lewdev's version, checked against `engines.lewdev`. */
  version: string;
  api: HostApi | null;
  /** The wider API the built-in pages use; usually the same object as `api`. */
  core?: CoreApi | null;
  profile: { name: string; apiUrl: string } | null;
  env?: Env;
  /** Plugin folders to load in addition to the lockfile, for tests and `--plugin` dev runs. */
  extraPluginDirs?: string[];
  companions?: CompanionProvider;
  hookTimeoutMs?: number;
  /** Install, update and remove, for the built-in Plugins pages. */
  admin?: PluginAdmin;
  /** Checks a new profile's server and token; defaults to listing its sandboxes. */
  probeServer?: ServerProbe;
}

class PluginError extends Error {
  override name = "PluginError";
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new PluginError(`${what} took longer than ${ms / 1000}s.`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const unavailableCompanion: CompanionHandle = {
  ensure: () => Promise.reject(new PluginError("The sandbox companion isn't available here.")),
  status: () => ({
    installed: false,
    version: null,
    daemon: false,
    connected: false,
    conversations: [],
  }),
  command: () => Promise.reject(new PluginError("The sandbox companion isn't available here.")),
  follow: () => () => {},
  writeCache: () => Promise.reject(new PluginError("The sandbox companion isn't available here.")),
};

const SECRETISH = /token|secret|password|key/i;

/**
 * Loads plugins and gives frontends one place to find what they contribute.
 * UI-free: the TUI uses it in-process and `serve` puts it behind a WebSocket.
 */
export class PluginHost {
  readonly paths: HostPaths;
  readonly events = new EventBus();
  readonly ui = new UiHub();
  readonly version: string;
  /** The environment config paths come from; tests pass a temporary one. */
  readonly env: Env;
  readonly profile: { name: string; apiUrl: string } | null;
  readonly probeServer: ServerProbe;

  #api: HostApi | null;
  #core: CoreApi | null;
  #companions: CompanionProvider | null;
  readonly #extraDirs: string[];
  readonly #hookTimeoutMs: number;
  #admin: PluginAdmin;
  readonly #plugins = new Map<string, LoadedPlugin>();
  readonly #infos = new Map<string, PluginInfo>();
  readonly #services = new Map<string, unknown>();
  #loaded = false;

  constructor(options: HostOptions) {
    this.paths = hostPaths(options.env);
    this.env = options.env ?? process.env;
    this.version = options.version;
    this.profile = options.profile;
    this.probeServer =
      options.probeServer ??
      (async (config) => {
        await LewdevApi.fromConfig(config).listSandboxes();
      });
    this.#api = options.api;
    this.#core = options.core ?? null;
    this.#companions = options.companions ?? null;
    this.#extraDirs = options.extraPluginDirs ?? [];
    this.#hookTimeoutMs = options.hookTimeoutMs ?? HOOK_TIMEOUT_MS;
    this.#admin = options.admin ?? {};
  }

  get api(): HostApi | null {
    return this.#api;
  }

  /** The API for the built-in pages, or null when lewdev isn't connected. */
  get core(): CoreApi | null {
    return this.#core;
  }

  setCompanions(provider: CompanionProvider): void {
    this.#companions = provider;
  }

  get profileSegment(): string {
    return safeSegment(this.profile?.name ?? "default", "Profile");
  }

  // ------------------------------------------------------------ loading

  /** Reads the lockfile and loads every enabled plugin. Never throws for one plugin's failure. */
  async load(): Promise<PluginInfo[]> {
    if (this.#loaded) {
      return this.plugins();
    }
    this.#loaded = true;
    this.#loadBuiltin();
    const lock = await readLock(this.paths.lockFile).catch(() => ({
      version: 1 as const,
      plugins: {},
    }));

    const candidates: { dir: string; entry: LockEntry; manifest: PluginManifest }[] = [];
    const entries: [string, LockEntry][] = Object.entries(lock.plugins);
    for (const dir of this.#extraDirs) {
      entries.push([
        `extra:${dir}`,
        {
          source: `link:${dir}`,
          version: "0.0.0",
          enabled: true,
          updates: "off",
          installedAt: new Date(0).toISOString(),
        },
      ]);
    }

    for (const [key, entry] of entries) {
      const dir = linkPath(entry) ?? join(this.paths.pluginsDir, key, entry.version);
      let manifest: PluginManifest;
      try {
        manifest = await readManifest(dir);
      } catch (error) {
        this.#infos.set(key, this.#failedInfo(key, entry, describeError(error)));
        continue;
      }
      if (!key.startsWith("extra:") && manifest.id !== key) {
        this.#infos.set(
          key,
          this.#failedInfo(key, entry, `Its manifest says it is ${manifest.id}, not ${key}.`),
        );
        continue;
      }
      if (this.#infos.has(manifest.id) || candidates.some((c) => c.manifest.id === manifest.id)) {
        continue;
      }
      const info: PluginInfo = {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        ...(manifest.description ? { description: manifest.description } : {}),
        source: entry.source,
        state: "disabled",
        permissions: manifest.permissions ?? [],
        linked: isLinked(entry),
      };
      if (!entry.enabled) {
        this.#infos.set(manifest.id, { ...info, reason: "Disabled." });
        continue;
      }
      const problem = compatibility(manifest, this.version);
      if (problem) {
        this.#infos.set(manifest.id, { ...info, state: "failed", reason: problem.reason });
        continue;
      }
      this.#infos.set(manifest.id, info);
      candidates.push({ dir, entry, manifest });
    }

    for (const candidate of this.#loadOrder(candidates)) {
      await this.#loadOne(candidate.dir, candidate.entry, candidate.manifest);
    }
    await this.runHook("app.start", { profile: this.profile?.name ?? null });
    return this.plugins();
  }

  /** The admin the built-in pages use; set before `load()`. */
  setAdmin(admin: PluginAdmin): void {
    this.#admin = admin;
  }

  #loadBuiltin(): void {
    const definition = builtinPlugin(this, this.#admin);
    const entry: LockEntry = {
      source: "builtin",
      version: BUILTIN_MANIFEST.version,
      enabled: true,
      updates: "off",
      installedAt: new Date(0).toISOString(),
    };
    this.#plugins.set(BUILTIN_ID, {
      manifest: BUILTIN_MANIFEST,
      definition,
      dir: "",
      entry,
      ctx: this.#context(BUILTIN_MANIFEST, definition),
    });
    this.#infos.set(BUILTIN_ID, {
      id: BUILTIN_ID,
      name: BUILTIN_MANIFEST.name,
      version: this.version,
      source: "builtin",
      state: "active",
      permissions: [],
      linked: false,
    });
  }

  #failedInfo(key: string, entry: LockEntry, reason: string): PluginInfo {
    return {
      id: key,
      name: key,
      version: entry.version,
      source: entry.source,
      state: "failed",
      reason,
      permissions: [],
      linked: isLinked(entry),
    };
  }

  /** Requirements first; a plugin whose requirement is missing or out of range fails. */
  #loadOrder<T extends { manifest: PluginManifest }>(candidates: T[]): T[] {
    const byId = new Map(candidates.map((c) => [c.manifest.id, c]));
    const ordered: T[] = [];
    const visiting = new Set<string>();
    const done = new Set<string>();
    const visit = (candidate: T): boolean => {
      const id = candidate.manifest.id;
      if (done.has(id)) return true;
      if (visiting.has(id)) {
        this.#fail(id, "Its requirements form a cycle.");
        return false;
      }
      visiting.add(id);
      for (const [required, range] of Object.entries(candidate.manifest.requires ?? {})) {
        const dependency = byId.get(required);
        if (!dependency) {
          this.#fail(id, `It requires ${required} ${range}, which isn't installed and enabled.`);
          visiting.delete(id);
          return false;
        }
        if (!Bun.semver.satisfies(dependency.manifest.version, range)) {
          this.#fail(
            id,
            `It requires ${required} ${range}; ${dependency.manifest.version} is installed.`,
          );
          visiting.delete(id);
          return false;
        }
        if (!visit(dependency)) {
          this.#fail(id, `It requires ${required}, which couldn't load.`);
          visiting.delete(id);
          return false;
        }
      }
      visiting.delete(id);
      done.add(id);
      ordered.push(candidate);
      return true;
    };
    for (const candidate of candidates) visit(candidate);
    return ordered;
  }

  #fail(id: string, reason: string): void {
    const info = this.#infos.get(id);
    if (info) {
      this.#infos.set(id, { ...info, state: "failed", reason });
    }
    this.#plugins.delete(id);
  }

  async #loadOne(dir: string, entry: LockEntry, manifest: PluginManifest): Promise<void> {
    const info = this.#infos.get(manifest.id);
    if (info?.state === "failed") return;
    let definition: PluginDefinition;
    try {
      const main = join(dir, manifest.main);
      // Linked plugins reload on restart; the query keeps Bun from serving a stale copy.
      const stamp = isLinked(entry) ? `?v=${(await stat(main)).mtimeMs}` : "";
      const mod = (await import(`${main}${stamp}`)) as { default?: unknown };
      definition = checkDefinition(mod.default, manifest);
    } catch (error) {
      this.#fail(manifest.id, `It failed to load: ${describeError(error)}`);
      return;
    }
    const plugin: LoadedPlugin = {
      manifest,
      definition,
      dir,
      entry,
      ctx: this.#context(manifest, definition),
    };
    this.#plugins.set(manifest.id, plugin);
    for (const name of manifest.provides ?? []) {
      const factory = definition.services?.[name];
      if (factory && !this.#services.has(name)) {
        try {
          this.#services.set(name, factory(plugin.ctx));
        } catch (error) {
          plugin.ctx.log.error(`Service ${name} failed to start`, { error: describeError(error) });
        }
      }
    }
    if (definition.activate) {
      try {
        await withTimeout(
          Promise.resolve(definition.activate(plugin.ctx)),
          ACTIVATE_TIMEOUT_MS,
          `${manifest.name} starting`,
        );
      } catch (error) {
        this.#fail(manifest.id, `It failed to start: ${describeError(error)}`);
        return;
      }
    }
    if (info) {
      this.#infos.set(manifest.id, { ...info, state: "active" });
    }
  }

  async dispose(): Promise<void> {
    this.#companions?.dispose?.();
    for (const plugin of this.#plugins.values()) {
      try {
        await withTimeout(
          Promise.resolve(plugin.definition.deactivate?.()),
          2000,
          `${plugin.manifest.name} stopping`,
        );
      } catch {
        // Shutting down regardless.
      }
    }
  }

  // ------------------------------------------------------------ registries

  plugins(): PluginInfo[] {
    return [...this.#infos.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  plugin(id: string): LoadedPlugin | undefined {
    return this.#plugins.get(id);
  }

  #views(placement: ViewContribution<never>["placement"]): RegisteredView[] {
    const out: RegisteredView[] = [];
    for (const plugin of this.#plugins.values()) {
      for (const contribution of plugin.definition.views ?? []) {
        if (contribution.placement === placement) {
          out.push({
            pluginId: plugin.manifest.id,
            viewId: contribution.id,
            contribution,
            order: contribution.order ?? 100,
          });
        }
      }
    }
    return out.sort((a, b) => a.order - b.order || a.viewId.localeCompare(b.viewId));
  }

  sandboxTabs(): RegisteredView[] {
    return this.#views("sandbox-tab");
  }

  homeTabs(): RegisteredView[] {
    return this.#views("home-tab");
  }

  findView(ref: ViewRef): RegisteredView | undefined {
    const plugin = this.#plugins.get(ref.pluginId);
    const contribution = plugin?.definition.views?.find((view) => view.id === ref.viewId);
    return contribution ? { ...ref, contribution, order: contribution.order ?? 100 } : undefined;
  }

  viewTitle(ref: ViewRef, params: ViewParams): string {
    const view = this.findView(ref);
    if (!view) return ref.viewId;
    const title = view.contribution.title;
    try {
      return typeof title === "function" ? title(params) : title;
    } catch {
      return ref.viewId;
    }
  }

  sandboxActions(): RegisteredAction[] {
    const out: RegisteredAction[] = [];
    for (const plugin of this.#plugins.values()) {
      for (const contribution of plugin.definition.actions ?? []) {
        if (contribution.scope === "sandbox") {
          out.push({ pluginId: plugin.manifest.id, contribution });
        }
      }
    }
    return out;
  }

  findAction(pluginId: string, actionId: string): RegisteredAction | undefined {
    const contribution = this.#plugins
      .get(pluginId)
      ?.definition.actions?.find((action) => action.id === actionId);
    return contribution ? { pluginId, contribution } : undefined;
  }

  commands(): { pluginId: string; contribution: CommandContribution }[] {
    const out: { pluginId: string; contribution: CommandContribution }[] = [];
    for (const plugin of this.#plugins.values()) {
      for (const contribution of plugin.definition.commands ?? []) {
        out.push({ pluginId: plugin.manifest.id, contribution });
      }
    }
    return out;
  }

  /** Runs `lewdev <plugin> <command> …`. Returns the exit code. */
  async runCommand(pluginId: string, argv: string[], io: CommandIo): Promise<number> {
    const plugin = this.#plugins.get(pluginId);
    if (!plugin) {
      const info = this.#infos.get(pluginId);
      io.stderr(
        info?.reason
          ? `${pluginId}: ${info.reason}\n`
          : `There's no plugin or command named ${pluginId}.\n`,
      );
      return 1;
    }
    const [name, ...rest] = argv;
    const commands = plugin.definition.commands ?? [];
    const command = commands.find((entry) => entry.name === name);
    if (!command) {
      const lines = commands.map(
        (entry) => `  lewdev ${pluginId} ${entry.name.padEnd(12)} ${entry.summary}`,
      );
      io.stderr(
        `${name ? `There's no command ${pluginId} ${name}.\n` : ""}Usage:\n${lines.join("\n") || "  (this plugin has no commands)"}\n`,
      );
      return name ? 1 : 0;
    }
    try {
      return await command.run(plugin.ctx, rest, io);
    } catch (error) {
      io.stderr(`${describeError(error)}\n`);
      return 1;
    }
  }

  settingsSpec(pluginId: string): Record<string, SettingSpec> {
    return this.#plugins.get(pluginId)?.definition.settings ?? {};
  }

  /** A service another plugin provides, or undefined. */
  service<T>(name: string): T | undefined {
    return this.#services.get(name) as T | undefined;
  }

  agentTools(): { pluginId: string; tool: AgentTool }[] {
    const out: { pluginId: string; tool: AgentTool }[] = [];
    for (const plugin of this.#plugins.values()) {
      if (!(plugin.manifest.permissions ?? []).includes("agentTools")) continue;
      for (const tool of plugin.definition.agentTools ?? []) {
        out.push({ pluginId: plugin.manifest.id, tool });
      }
    }
    return out;
  }

  async callAgentTool(name: string, input: JsonObject, caller: AgentToolCaller): Promise<Json> {
    const found = this.agentTools().find((entry) => entry.tool.name === name);
    if (!found) {
      throw new PluginError(`There's no lewdev tool named ${name}.`);
    }
    const plugin = this.#plugins.get(found.pluginId);
    if (!plugin) {
      throw new PluginError(`The plugin for ${name} isn't loaded.`);
    }
    return found.tool.run(plugin.ctx, input, caller);
  }

  // ------------------------------------------------------------ hooks

  /**
   * Runs every plugin's handler for a hook, each with a time limit. A failing
   * handler becomes a toast and a log line, never an exception.
   */
  async runHook<K extends HookName>(
    name: K,
    payload: HookPayloads[K],
  ): Promise<{ pluginId: string; result: HookResult }[]> {
    const results: { pluginId: string; result: HookResult }[] = [];
    if (name === "sandbox.deleted") {
      this.#companions?.forget?.((payload as HookPayloads["sandbox.deleted"]).sandboxId);
    }
    for (const plugin of this.#plugins.values()) {
      const handler = plugin.definition.hooks?.[name] as
        | ((
            ctx: PluginContext,
            p: HookPayloads[K],
          ) => Promise<HookResult | undefined> | HookResult | undefined)
        | undefined;
      if (!handler) continue;
      try {
        const result = await withTimeout(
          Promise.resolve(handler(plugin.ctx, payload)),
          this.#hookTimeoutMs,
          `${plugin.manifest.name}'s ${name} hook`,
        );
        if (result) results.push({ pluginId: plugin.manifest.id, result });
      } catch (error) {
        const message = `${plugin.manifest.name}: ${describeError(error)}`;
        plugin.ctx.log.error(`${name} hook failed`, { error: describeError(error) });
        this.ui.toast({ message, tone: "error" });
      }
    }
    return results;
  }

  addUi(ui: HostUi): () => void {
    return this.ui.add(ui);
  }

  toast(toast: Toast): void {
    this.ui.toast(toast);
  }

  // ------------------------------------------------------------ settings and secrets

  #settingsPath(pluginId: string): string {
    return join(
      this.paths.settingsDir,
      this.profileSegment,
      `${safeSegment(pluginId, "Plugin id")}.json`,
    );
  }

  #secretsPath(pluginId: string): string {
    return join(
      this.paths.secretsDir,
      this.profileSegment,
      `${safeSegment(pluginId, "Plugin id")}.json`,
    );
  }

  async getSettings(pluginId: string): Promise<Record<string, Json>> {
    const stored = await readJsonFile<Record<string, Json>>(this.#settingsPath(pluginId), {});
    const spec = this.settingsSpec(pluginId);
    const out: Record<string, Json> = {};
    for (const [key, entry] of Object.entries(spec)) {
      if (entry.type === "secret") continue;
      const value = stored[key];
      if (value !== undefined) {
        out[key] = value;
      } else if ("default" in entry && entry.default !== undefined) {
        out[key] = entry.default;
      }
    }
    for (const [key, value] of Object.entries(stored)) {
      if (!(key in spec)) out[key] = value;
    }
    return out;
  }

  async setSettings(pluginId: string, values: Record<string, Json>): Promise<void> {
    const spec = this.settingsSpec(pluginId);
    const current = await readJsonFile<Record<string, Json>>(this.#settingsPath(pluginId), {});
    const next = { ...current };
    for (const [key, value] of Object.entries(values)) {
      if (spec[key]?.type === "secret") {
        throw new PluginError(`${key} is a secret; store it with secrets, not settings.`);
      }
      next[key] = value;
    }
    await writePrivateJson(this.#settingsPath(pluginId), next);
  }

  async getSecret(pluginId: string, key: string): Promise<string | null> {
    const stored = await readJsonFile<Record<string, string>>(this.#secretsPath(pluginId), {});
    return typeof stored[key] === "string" ? stored[key] : null;
  }

  async setSecret(pluginId: string, key: string, value: string | null): Promise<void> {
    const stored = await readJsonFile<Record<string, string>>(this.#secretsPath(pluginId), {});
    if (value === null) {
      delete stored[key];
    } else {
      stored[key] = value;
    }
    await writePrivateJson(this.#secretsPath(pluginId), stored);
  }

  /** `set` or `not set` per secret setting; never the value. */
  async secretStatus(pluginId: string): Promise<Record<string, boolean>> {
    const stored = await readJsonFile<Record<string, string>>(this.#secretsPath(pluginId), {});
    const out: Record<string, boolean> = {};
    for (const [key, entry] of Object.entries(this.settingsSpec(pluginId))) {
      if (entry.type === "secret") out[key] = typeof stored[key] === "string" && stored[key] !== "";
    }
    return out;
  }

  // ------------------------------------------------------------ context

  #requireApi(): HostApi {
    if (!this.#api) {
      throw new PluginError("lewdev isn't connected to an AerolVM server.");
    }
    return this.#api;
  }

  #context(manifest: PluginManifest, definition: PluginDefinition): PluginContext {
    const id = manifest.id;
    const permissions = new Set(manifest.permissions ?? []);
    const need = (permission: string) => {
      if (!permissions.has(permission as never)) {
        throw new PluginError(`${manifest.name} didn't ask for the ${permission} permission.`);
      }
    };
    const host = this;
    const logFile = join(this.paths.logsDir, `${safeSegment(id, "Plugin id")}.log`);
    const write = (level: string, message: string, fields?: JsonObject) => {
      const redacted: JsonObject = {};
      for (const [key, value] of Object.entries(fields ?? {})) {
        redacted[key] = SECRETISH.test(key) ? "[redacted]" : value;
      }
      const line = `${JSON.stringify({ at: new Date().toISOString(), level, message, ...redacted })}\n`;
      void mkdir(this.paths.logsDir, { recursive: true, mode: 0o700 })
        .then(() => appendFile(logFile, line, { mode: 0o600 }))
        .catch(() => {});
    };
    const storageDir = join(this.paths.dataDir, safeSegment(id, "Plugin id"), this.profileSegment);

    const sandbox = (sandboxId: string): SandboxHandle => ({
      id: sandboxId,
      async exec(command, options) {
        need("sandbox.exec");
        return host.#requireApi().exec(sandboxId, command, options);
      },
      files: {
        async read(path) {
          need("sandbox.files");
          return new TextDecoder().decode(await host.#requireApi().downloadFile(sandboxId, path));
        },
        async write(path, data, options) {
          need("sandbox.files");
          await host.#requireApi().uploadFile(sandboxId, path, data, {
            atomic: true,
            ...(options?.mode ? { mode: options.mode } : {}),
          });
        },
        async exists(path) {
          need("sandbox.files");
          return host.#requireApi().fileExists(sandboxId, path);
        },
        async mkdir(path) {
          need("sandbox.files");
          await host.#requireApi().makeDir(sandboxId, path, { parents: true });
        },
        async remove(path) {
          need("sandbox.files");
          await host.#requireApi().deleteFile(sandboxId, path, { recursive: true });
        },
      },
      sessions: {
        async list() {
          need("sandbox.sessions");
          const sessions = await host.#requireApi().listSessions(sandboxId);
          return sessions.map((s) => ({
            id: s.id,
            name: s.name,
            status: s.status,
            pty: s.pty,
            createdAt: s.createdAt,
          }));
        },
        async create(options) {
          need("sandbox.sessions");
          const s = await host.#requireApi().createSession(sandboxId, {
            name: options.name,
            argv: ["bash", "-lc", options.command],
            pty: true,
            workDir: options.workDir ?? "/root",
            env: { TERM: "xterm-256color", COLORTERM: "truecolor", ...(options.env ?? {}) },
            cols: options.cols ?? 120,
            rows: options.rows ?? 36,
          });
          return { id: s.id, name: s.name, status: s.status, pty: s.pty, createdAt: s.createdAt };
        },
        async kill(sessionId) {
          need("sandbox.sessions");
          await host.#requireApi().deleteSession(sandboxId, sessionId);
        },
        async log(sessionId) {
          need("sandbox.sessions");
          return new TextDecoder().decode(
            await host.#requireApi().sessionLog(sandboxId, sessionId),
          );
        },
      },
      get companion(): CompanionHandle {
        if (!permissions.has("sandbox.companion")) {
          return {
            ...unavailableCompanion,
            ensure: () =>
              Promise.reject(
                new PluginError(
                  `${manifest.name} didn't ask for the sandbox.companion permission.`,
                ),
              ),
          };
        }
        return host.#companions?.handle(sandboxId) ?? unavailableCompanion;
      },
    });

    const urlSettingOrigins = async (): Promise<string[]> => {
      const settings = await host.getSettings(id);
      const origins: string[] = [];
      for (const [key, spec] of Object.entries(definition.settings ?? {})) {
        const value = settings[key];
        if (spec.type === "url" && typeof value === "string" && value) {
          try {
            origins.push(new URL(value).origin);
          } catch {
            // Not a URL; it can't allow anything.
          }
        }
      }
      return origins;
    };

    return {
      pluginId: id,
      profile: this.profile,
      principal: { kind: "local" },
      sandboxes: {
        async list() {
          const sandboxes = await host.#requireApi().listSandboxes();
          return sandboxes.map((s) => ({ id: s.id, name: s.name ?? null, status: s.status }));
        },
        async get(sandboxId) {
          const s = await host.#requireApi().getSandbox(sandboxId);
          return { id: s.id, name: s.name ?? null, status: s.status };
        },
      },
      sandbox,
      settings: {
        get: () => host.getSettings(id),
        set: (values) => host.setSettings(id, values),
      },
      secrets: {
        get: (key) => host.getSecret(id, key),
        set: (key, value) => host.setSecret(id, key, value),
        delete: (key) => host.setSecret(id, key, null),
      },
      get storage() {
        if (!permissions.has("storage")) {
          throw new PluginError(`${manifest.name} didn't ask for the storage permission.`);
        }
        // Made on first use, private, so a plugin can open files there at once.
        mkdirSync(storageDir, { recursive: true, mode: 0o700 });
        return { dir: storageDir };
      },
      async fetch(url, init) {
        const origin = new URL(url).origin;
        const allowed = new Set([
          ...(manifest.network ?? []).map((entry) => new URL(entry).origin),
          ...(await urlSettingOrigins()),
        ]);
        if (!allowed.has(origin)) {
          throw new PluginError(`${manifest.name} may not reach ${origin}.`);
        }
        return fetch(url, init);
      },
      services: {
        get: <T>(name: string) => host.service<T>(name),
      },
      events: {
        emit: (name, data) => host.events.emit(name, data),
        on: (name, handler) => host.events.on(name, handler),
      },
      ui: {
        toast: (message, tone) => host.toast({ message, tone: tone ?? "default" }),
      },
      hooks: {
        run: async (name, payload) => {
          if (!(PLUGIN_HOOKS as readonly string[]).includes(name)) {
            throw new PluginError(`Plugins can't start the ${name} hook.`);
          }
          const results = await host.runHook(name, payload);
          return results.filter((entry) => entry.pluginId !== id).map((entry) => entry.result);
        },
      },
      log: {
        info: (message, fields) => write("info", message, fields),
        warn: (message, fields) => write("warn", message, fields),
        error: (message, fields) => write("error", message, fields),
      },
    };
  }
}

/** Checks the shape of a plugin's default export and its contributions. */
export function checkDefinition(value: unknown, manifest: PluginManifest): PluginDefinition {
  if (typeof value !== "object" || value === null) {
    throw new PluginError("Its main file must `export default definePlugin({...})`.");
  }
  const definition = value as PluginDefinition;
  const viewIds = new Set<string>();
  for (const view of definition.views ?? []) {
    if (typeof view.id !== "string" || typeof view.render !== "function") {
      throw new PluginError("Every view needs an id and a render function.");
    }
    if (viewIds.has(view.id)) {
      throw new PluginError(`It declares the view ${view.id} twice.`);
    }
    if (!["sandbox-tab", "home-tab", "page"].includes(view.placement)) {
      throw new PluginError(`View ${view.id} has an unknown placement.`);
    }
    viewIds.add(view.id);
  }
  for (const action of definition.actions ?? []) {
    if (action.style === "destructive" && !action.confirm) {
      throw new PluginError(`Action ${action.id} is destructive but has no confirmation.`);
    }
  }
  for (const command of definition.commands ?? []) {
    if (!/^[a-z][a-z0-9-]*$/.test(command.name)) {
      throw new PluginError(`Command ${command.name} isn't a valid command name.`);
    }
  }
  for (const name of manifest.provides ?? []) {
    if (!definition.services?.[name]) {
      throw new PluginError(`Its manifest provides ${name}, but it has no service by that name.`);
    }
  }
  return definition;
}
