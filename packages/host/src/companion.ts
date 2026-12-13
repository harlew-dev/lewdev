/**
 * The host side of lewdev-sandbox, the companion in each sandbox.
 *
 * `ensure()` installs the right build (checked against
 * /usr/local/lib/lewdev/VERSION), writes tools.json and mcp.json, starts the
 * `lewdev-agentd` PTY session if it isn't running, and opens the channel: an
 * execStream running `lewdev-sandbox channel` that carries newline-delimited
 * JSON frames. Nothing in the sandbox dials out and no port is exposed.
 *
 * The SDK drops writes made before a stream is open, so nothing is sent
 * until the channel's `hello` arrives.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describeError, expectedChecksum, verifyReleaseSignature } from "@lewdev/core";
import type {
  AgentEvent,
  CompanionHandle,
  CompanionStatus,
  Json,
  JsonObject,
} from "@lewdev/plugin-api";

import type { HostApi } from "./api.js";
import type { CompanionProvider, PluginHost } from "./host.js";
import { readLimited, RegistryError } from "./registry.js";
import { writePrivateFile } from "./files.js";

export const LIB_DIR = "/usr/local/lib/lewdev";
export const BIN = `${LIB_DIR}/lewdev-sandbox`;
export const HOME_DIR = "/root/.lewdev";
export const AGENTD_SESSION = "lewdev-agentd";
const HELLO_TIMEOUT_MS = 20_000;
const COMMAND_TIMEOUT_MS = 60_000;
const PING_EVERY_MS = 30_000;
const MAX_LINE = 16 * 1024 * 1024;

export type Arch = "amd64" | "arm64";

/** Where lewdev-sandbox binaries come from. */
export interface CompanionSource {
  /** The identity written to VERSION; a different one means reinstall. */
  identity(arch: Arch): Promise<string>;
  binary(arch: Arch): Promise<Uint8Array>;
}

/** Binaries built locally by sandbox/build.sh, for running from source. */
export function localCompanionSource(dir: string): CompanionSource {
  const cache = new Map<Arch, Promise<Uint8Array>>();
  const read = (arch: Arch) => {
    let entry = cache.get(arch);
    if (!entry) {
      entry = readFile(join(dir, `lewdev-sandbox-linux-${arch}`)).then(
        (data) => new Uint8Array(data),
        () => {
          throw new Error(
            `There's no lewdev-sandbox build for ${arch} in ${dir}. Run sandbox/build.sh first.`,
          );
        },
      );
      cache.set(arch, entry);
    }
    return entry;
  };
  return {
    async identity(arch) {
      const data = await read(arch);
      return `dev-${createHash("sha256").update(data).digest("hex").slice(0, 12)}`;
    },
    binary: read,
  };
}

/**
 * The binaries attached to lewdev's own release, verified with the release's
 * signed SHA256SUMS like `lewdev update`, and cached in the config dir.
 */
export function releaseCompanionSource(options: {
  version: string;
  cacheDir: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  publicKeyPem?: string | null;
  repo?: string;
}): CompanionSource {
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const base = `https://github.com/${options.repo ?? "harlew-dev/lewdev"}/releases/download/v${options.version}/`;
  const get = async (name: string, max: number): Promise<Uint8Array> => {
    let response: Response;
    try {
      response = await doFetch(base + name, {
        redirect: "follow",
        signal: AbortSignal.timeout(120_000),
      });
    } catch (error) {
      throw new RegistryError(`Couldn't download ${name}: ${describeError(error)}`);
    }
    if (!response.ok) throw new RegistryError(`GitHub answered ${response.status} for ${name}.`);
    return readLimited(response, max, name);
  };
  const cached = new Map<Arch, Promise<Uint8Array>>();
  return {
    identity: async () => options.version,
    binary(arch) {
      let entry = cached.get(arch);
      if (!entry) {
        entry = (async () => {
          const name = `lewdev-sandbox-linux-${arch}`;
          const path = join(options.cacheDir, `${name}-${options.version}`);
          const sums = await get("SHA256SUMS", 1024 * 1024);
          const expected = expectedChecksum(new TextDecoder().decode(sums), name);
          try {
            const local = new Uint8Array(await readFile(path));
            if (createHash("sha256").update(local).digest("hex") === expected) return local;
          } catch {
            // Not cached yet.
          }
          const signature = await get("SHA256SUMS.sig", 1024);
          const ok = verifyReleaseSignature(
            options.version,
            Buffer.from(sums),
            Buffer.from(signature),
            ...(options.publicKeyPem === undefined ? [] : [options.publicKeyPem]),
          );
          if (!ok) throw new RegistryError("The release checksums' signature doesn't verify.");
          const data = await get(name, 64 * 1024 * 1024);
          if (createHash("sha256").update(data).digest("hex") !== expected) {
            throw new RegistryError(`${name} doesn't match the release checksums.`);
          }
          await writePrivateFile(path, data);
          return data;
        })();
        entry.catch(() => cached.delete(arch));
        cached.set(arch, entry);
      }
      return entry;
    },
  };
}

export function archFromUname(uname: string): Arch {
  const machine = uname.trim();
  if (machine === "x86_64" || machine === "amd64") return "amd64";
  if (machine === "aarch64" || machine === "arm64") return "arm64";
  throw new Error(`lewdev-sandbox doesn't run on ${machine || "this architecture"} yet.`);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Splits a byte stream into lines. */
export class LineReader {
  #buffer = "";
  readonly #decoder = new TextDecoder();
  constructor(private readonly onLine: (line: string) => void) {}

  push(chunk: Uint8Array): void {
    this.#buffer += this.#decoder.decode(chunk, { stream: true });
    if (this.#buffer.length > MAX_LINE) {
      this.#buffer = "";
      throw new Error("The companion sent a line that's too long.");
    }
    let index = this.#buffer.indexOf("\n");
    while (index !== -1) {
      const line = this.#buffer.slice(0, index).trim();
      this.#buffer = this.#buffer.slice(index + 1);
      if (line) this.onLine(line);
      index = this.#buffer.indexOf("\n");
    }
  }
}

interface Frame {
  type: string;
  id?: string;
  build?: string;
  agentd_build?: string;
  agentd?: boolean;
  conversations?: { id: string; events_through: number; state: string }[];
  response?: JsonObject;
  conversation?: string;
  events?: AgentEvent[];
  tool?: string;
  input?: JsonObject;
  caller?: JsonObject;
  entries?: { id: string; tool: string; input: JsonObject; caller?: JsonObject; at?: string }[];
  message?: string;
  code?: string;
}

interface Follower {
  conversation: string;
  last: number;
  onEvents: (events: AgentEvent[]) => void;
}

type CompanionApi = Pick<
  HostApi,
  "exec" | "execStream" | "uploadFile" | "makeDir" | "listSessions" | "createSession"
>;

/** Where things live in the sandbox; tests point these at a temp dir. */
export interface CompanionPaths {
  lib: string;
  home: string;
  /** A symlink on PATH to the current binary, or null for none. */
  binLink: string | null;
}

export const DEFAULT_PATHS: CompanionPaths = {
  lib: LIB_DIR,
  home: HOME_DIR,
  binLink: "/usr/local/bin/lewdev-sandbox",
};

export interface CompanionManagerOptions {
  api: CompanionApi;
  paths?: CompanionPaths;
  source: CompanionSource;
  host: PluginHost;
  /** For tests: how long to wait between reconnects. */
  reconnectMs?: number;
}

/** One sandbox's companion: install, daemon, channel. */
export class SandboxCompanion implements CompanionHandle {
  readonly sandboxId: string;
  readonly #options: CompanionManagerOptions;
  readonly #paths: CompanionPaths;
  #status: CompanionStatus = {
    installed: false,
    version: null,
    daemon: false,
    connected: false,
    conversations: [],
  };
  #ensuring: Promise<CompanionStatus> | null = null;
  #stream: { write(data: string): void; close(): void } | null = null;
  #helloWaiters: ((ok: boolean, error?: Error) => void)[] = [];
  #pending = new Map<string, (frame: Frame) => void>();
  #followers = new Set<Follower>();
  #build = "";
  #disposed = false;
  #reconnect: ReturnType<typeof setTimeout> | null = null;
  #ping: ReturnType<typeof setInterval> | null = null;
  #lastPong = 0;

  constructor(sandboxId: string, options: CompanionManagerOptions) {
    this.sandboxId = sandboxId;
    this.#options = options;
    this.#paths = options.paths ?? DEFAULT_PATHS;
  }

  get #bin(): string {
    return `${this.#paths.lib}/lewdev-sandbox`;
  }

  status(): CompanionStatus {
    return { ...this.#status, conversations: [...this.#status.conversations] };
  }

  ensure(): Promise<CompanionStatus> {
    if (this.#status.connected) return Promise.resolve(this.status());
    this.#ensuring ??= this.#ensure().finally(() => {
      this.#ensuring = null;
    });
    return this.#ensuring;
  }

  async #ensure(): Promise<CompanionStatus> {
    const { api } = this.#options;
    let probe: { stdout: string; stderr: string; exitCode: number };
    try {
      probe = await api.exec(
        this.sandboxId,
        `uname -m; cat ${shellQuote(`${this.#paths.lib}/VERSION`)} 2>/dev/null || true`,
        { timeoutSeconds: 30 },
      );
    } catch (error) {
      const message = describeError(error);
      if (/501|not implemented/i.test(message)) {
        throw new Error(
          "This sandbox has no shell runtime (WASM and isolate sandboxes don't), so lewdev can't run its companion there.",
        );
      }
      throw error;
    }
    const [unameLine = "", installed = ""] = probe.stdout.split("\n");
    const arch = archFromUname(unameLine);
    const identity = await this.#options.source.identity(arch);
    if (installed.trim() !== identity) await this.#install(arch, identity);
    this.#status.installed = true;
    this.#status.version = identity;
    await this.#writeToolFiles();
    await this.#ensureDaemon();
    await this.#connect();
    return this.status();
  }

  async #install(arch: Arch, identity: string): Promise<void> {
    const { api, source } = this.#options;
    const data = await source.binary(arch);
    const file = `lewdev-sandbox-${identity}`;
    const lib = this.#paths.lib;
    await api.makeDir(this.sandboxId, lib, { parents: true, mode: 0o755 });
    await api.uploadFile(this.sandboxId, `${lib}/${file}`, data, { atomic: true, mode: 0o755 });
    const script = [
      "set -e",
      `cd ${shellQuote(lib)}`,
      `chmod 0755 ${shellQuote(file)}`,
      `./${shellQuote(file)} version >/dev/null`,
      `ln -sfn ${shellQuote(file)} lewdev-sandbox`,
      ...(this.#paths.binLink
        ? [`ln -sfn ${shellQuote(this.#bin)} ${shellQuote(this.#paths.binLink)}`]
        : []),
      `find . -maxdepth 1 -name 'lewdev-sandbox-*' ! -name ${shellQuote(file)} -delete`,
      `printf %s ${shellQuote(identity)} > VERSION`,
    ].join(" && ");
    const result = await api.exec(this.sandboxId, script, { timeoutSeconds: 60 });
    if (result.exitCode !== 0) {
      throw new Error(
        `Installing lewdev-sandbox failed: ${(result.stderr || result.stdout).trim()}`,
      );
    }
  }

  async #writeToolFiles(): Promise<void> {
    const { api, host } = this.#options;
    const tools = host.agentTools().map(({ tool }) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      offline: tool.offline,
      ...(tool.cacheFile ? { cacheFile: tool.cacheFile } : {}),
    }));
    const home = this.#paths.home;
    const mcp = { mcpServers: { lewdev: { command: this.#bin, args: ["mcp"] } } };
    await api.makeDir(this.sandboxId, `${home}/cache`, { parents: true, mode: 0o700 });
    await api.uploadFile(
      this.sandboxId,
      `${home}/tools.json`,
      `${JSON.stringify({ tools }, null, 2)}\n`,
      {
        atomic: true,
        mode: 0o600,
      },
    );
    await api.uploadFile(this.sandboxId, `${home}/mcp.json`, `${JSON.stringify(mcp, null, 2)}\n`, {
      atomic: true,
      mode: 0o600,
    });
  }

  /** Starts `lewdev-agentd` unless a running session already has that name. */
  async #ensureDaemon(): Promise<void> {
    const { api } = this.#options;
    const sessions = await api.listSessions(this.sandboxId);
    const running = sessions.some(
      (session) => session.name === AGENTD_SESSION && session.status === "running",
    );
    if (!running) {
      await api.createSession(this.sandboxId, {
        name: AGENTD_SESSION,
        argv: ["bash", "-lc", `exec ${shellQuote(this.#bin)} agentd serve`],
        workDir: "/root",
        pty: true,
        cols: 200,
        rows: 50,
      });
    }
    this.#status.daemon = true;
  }

  async #connect(): Promise<void> {
    if (this.#stream) return this.#waitHello();
    const reader = new LineReader((line) => this.#onLine(line));
    const handle = await this.#options.api.execStream(this.sandboxId, {
      command: `${shellQuote(this.#bin)} channel`,
      onStdout: (chunk) => {
        try {
          reader.push(chunk);
        } catch (error) {
          this.#closeStream(describeError(error));
        }
      },
      onStderr: () => {},
      onError: (message) => this.#closeStream(message),
    });
    this.#stream = handle;
    void handle.done.then(
      () => this.#closeStream("The channel ended."),
      (error: unknown) => this.#closeStream(describeError(error)),
    );
    return this.#waitHello();
  }

  #waitHello(): Promise<void> {
    if (this.#status.connected) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#helloWaiters = this.#helloWaiters.filter((entry) => entry !== waiter);
        this.#closeStream("No hello from the companion.");
        reject(new Error("lewdev-sandbox didn't answer in time."));
      }, HELLO_TIMEOUT_MS);
      const waiter = (ok: boolean, error?: Error) => {
        clearTimeout(timer);
        if (ok) resolve();
        else reject(error ?? new Error("The channel closed."));
      };
      this.#helloWaiters.push(waiter);
    });
  }

  #send(frame: JsonObject): void {
    if (!this.#stream || !this.#status.connected)
      throw new Error("lewdev-sandbox isn't connected.");
    this.#stream.write(`${JSON.stringify(frame)}\n`);
  }

  #onLine(line: string): void {
    let frame: Frame;
    try {
      frame = JSON.parse(line) as Frame;
    } catch {
      return;
    }
    switch (frame.type) {
      case "hello":
        this.#onHello(frame);
        break;
      case "result": {
        const waiter = frame.id ? this.#pending.get(frame.id) : undefined;
        if (waiter && frame.id) {
          this.#pending.delete(frame.id);
          waiter(frame);
        }
        break;
      }
      case "events":
        this.#onEvents(frame);
        break;
      case "tool.call":
        void this.#onToolCall(frame);
        break;
      case "outbox":
        void this.#onOutbox(frame);
        break;
      case "pong":
        this.#lastPong = Date.now();
        break;
      default:
        break;
    }
  }

  #onHello(frame: Frame): void {
    this.#status.connected = true;
    this.#status.daemon = frame.agentd === true;
    this.#status.conversations = frame.conversations ?? [];
    this.#build = frame.build ?? "";
    this.#lastPong = Date.now();
    for (const waiter of this.#helloWaiters.splice(0)) waiter(true);
    // Resume follows from what each follower last saw.
    const resumed = new Map<string, number>();
    for (const follower of this.#followers) {
      resumed.set(
        follower.conversation,
        Math.min(resumed.get(follower.conversation) ?? Infinity, follower.last),
      );
    }
    for (const [conversation, after] of resumed)
      this.#send({ type: "follow", conversation, after });
    this.#send({ type: "outbox.read" });
    if (this.#ping) clearInterval(this.#ping);
    this.#ping = setInterval(() => {
      if (Date.now() - this.#lastPong > PING_EVERY_MS * 3) {
        this.#closeStream("The channel stopped answering.");
        return;
      }
      try {
        this.#send({ type: "ping" });
      } catch {
        // Closing.
      }
    }, PING_EVERY_MS);
    this.#ping.unref?.();
    this.#options.host.events.emit("lewdev.companion.connected", { sandboxId: this.sandboxId });
  }

  #onEvents(frame: Frame): void {
    if (!frame.conversation || !frame.events?.length) return;
    for (const follower of this.#followers) {
      if (follower.conversation !== frame.conversation) continue;
      const fresh = frame.events.filter((event) => event.id > follower.last);
      if (fresh.length === 0) continue;
      follower.last = fresh[fresh.length - 1]?.id ?? follower.last;
      try {
        follower.onEvents(fresh);
      } catch {
        // A follower's error is its own.
      }
    }
  }

  async #onToolCall(frame: Frame): Promise<void> {
    const id = frame.id;
    if (!id) return;
    try {
      const result = await this.#options.host.callAgentTool(frame.tool ?? "", frame.input ?? {}, {
        sandboxId: this.sandboxId,
        ...(typeof frame.caller?.conversation === "string"
          ? { conversation: frame.caller.conversation }
          : {}),
        ...(typeof frame.caller?.agent === "string" ? { agent: frame.caller.agent } : {}),
      });
      this.#send({ type: "tool.result", id, ok: true, result: result ?? null });
    } catch (error) {
      try {
        this.#send({ type: "tool.result", id, ok: false, error: describeError(error) });
      } catch {
        // Disconnected; the agent gets `disconnected` from the daemon.
      }
    }
  }

  /** Runs calls queued while lewdev was away, then acknowledges them. */
  async #onOutbox(frame: Frame): Promise<void> {
    const ids: string[] = [];
    for (const entry of frame.entries ?? []) {
      try {
        await this.#options.host.callAgentTool(entry.tool, entry.input ?? {}, {
          sandboxId: this.sandboxId,
          ...(typeof entry.caller?.conversation === "string"
            ? { conversation: entry.caller.conversation }
            : {}),
          ...(typeof entry.caller?.agent === "string" ? { agent: entry.caller.agent } : {}),
          queuedId: entry.id,
          ...(typeof entry.at === "string" ? { queuedAt: entry.at } : {}),
        });
      } catch (error) {
        // Entries are acknowledged either way: a call that fails now would
        // fail on every retry, and the agent already moved on.
        this.#options.host.toast({
          message: `A queued ${entry.tool} call from ${this.sandboxId} failed: ${describeError(error)}`,
          tone: "warn",
        });
      }
      ids.push(entry.id);
    }
    if (ids.length > 0) {
      try {
        this.#send({ type: "outbox.ack", ids });
      } catch {
        // Next connection reads them again; tools must be idempotent by id.
      }
    }
  }

  #closeStream(reason: string): void {
    const stream = this.#stream;
    this.#stream = null;
    const wasConnected = this.#status.connected;
    this.#status.connected = false;
    if (this.#ping) clearInterval(this.#ping);
    this.#ping = null;
    try {
      stream?.close();
    } catch {
      // Already closed.
    }
    for (const waiter of this.#helloWaiters.splice(0)) waiter(false, new Error(reason));
    for (const [id, waiter] of this.#pending) {
      this.#pending.delete(id);
      waiter({
        type: "result",
        id,
        response: { ok: false, error: { code: "disconnected", message: reason } },
      });
    }
    if (wasConnected) {
      this.#options.host.events.emit("lewdev.companion.disconnected", {
        sandboxId: this.sandboxId,
      });
    }
    if (!this.#disposed && this.#followers.size > 0 && !this.#reconnect) {
      this.#reconnect = setTimeout(() => {
        this.#reconnect = null;
        void this.ensure().catch(() => {
          // Try again later while someone is following.
          if (this.#followers.size > 0 && !this.#disposed) this.#closeStream("Reconnect failed.");
        });
      }, this.#options.reconnectMs ?? 3_000);
      this.#reconnect.unref?.();
    }
  }

  async command(request: JsonObject, options: { timeoutMs?: number } = {}): Promise<JsonObject> {
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.ensure();
      const response = await this.#roundTrip(request, options.timeoutMs ?? COMMAND_TIMEOUT_MS);
      const code = (response.error as JsonObject | undefined)?.code;
      if (code === "not_running" || code === "upgrade") {
        await new Promise((resolve) => setTimeout(resolve, code === "upgrade" ? 1_500 : 500));
        await this.#ensureDaemon();
        await new Promise((resolve) => setTimeout(resolve, 700));
        continue;
      }
      return response;
    }
    throw new Error("lewdev-sandbox's daemon didn't start.");
  }

  #roundTrip(request: JsonObject, timeoutMs: number): Promise<JsonObject> {
    const id = randomBytes(8).toString("hex");
    return new Promise<JsonObject>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`lewdev-sandbox didn't answer ${String(request.command)} in time.`));
      }, timeoutMs);
      this.#pending.set(id, (frame) => {
        clearTimeout(timer);
        resolve(
          frame.response ?? { ok: false, error: { code: "bad_frame", message: "No response." } },
        );
      });
      try {
        this.#send({
          type: "command",
          id,
          request: { ...request, ...(this.#build ? { version: this.#build } : {}) },
        });
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(error);
      }
    });
  }

  follow(
    conversation: string,
    after: number,
    onEvents: (events: AgentEvent[]) => void,
  ): () => void {
    const follower: Follower = { conversation, last: after, onEvents };
    this.#followers.add(follower);
    if (this.#status.connected) {
      try {
        this.#send({ type: "follow", conversation, after });
      } catch {
        // Hello resends it.
      }
    } else {
      void this.ensure().catch(() => this.#closeStream("Couldn't connect."));
    }
    return () => {
      this.#followers.delete(follower);
      const others = [...this.#followers].some((entry) => entry.conversation === conversation);
      if (!others && this.#status.connected) {
        try {
          this.#send({ type: "unfollow", conversation });
        } catch {
          // Gone anyway.
        }
      }
    };
  }

  async writeCache(relativePath: string, data: Json): Promise<void> {
    const parts = relativePath.split("/").filter(Boolean);
    if (parts.length === 0 || parts.some((part) => part === ".." || part === ".")) {
      throw new Error(`Bad cache path ${relativePath}.`);
    }
    const path = `${this.#paths.home}/cache/${parts.join("/")}`;
    const dir = path.slice(0, path.lastIndexOf("/"));
    await this.#options.api.makeDir(this.sandboxId, dir, { parents: true, mode: 0o700 });
    await this.#options.api.uploadFile(this.sandboxId, path, `${JSON.stringify(data)}\n`, {
      atomic: true,
      mode: 0o600,
    });
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#reconnect) clearTimeout(this.#reconnect);
    this.#followers.clear();
    this.#closeStream("lewdev is closing.");
  }
}

export class CompanionManager implements CompanionProvider {
  readonly #options: CompanionManagerOptions;
  readonly #companions = new Map<string, SandboxCompanion>();

  constructor(options: CompanionManagerOptions) {
    this.#options = options;
  }

  handle(sandboxId: string): SandboxCompanion {
    let companion = this.#companions.get(sandboxId);
    if (!companion) {
      companion = new SandboxCompanion(sandboxId, this.#options);
      this.#companions.set(sandboxId, companion);
    }
    return companion;
  }

  /** Drops a sandbox's companion, e.g. after it's deleted. */
  forget(sandboxId: string): void {
    this.#companions.get(sandboxId)?.dispose();
    this.#companions.delete(sandboxId);
  }

  dispose(): void {
    for (const companion of this.#companions.values()) companion.dispose();
    this.#companions.clear();
  }
}
