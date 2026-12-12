import { execFile, spawn as nodeSpawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";

import { getConfigDir } from "./config.js";
import { getDirectSshAlias, getSshConfigPath, readDirectSshConfigBlock } from "./direct-ssh.js";
import { sanitizeSandboxId } from "./keys.js";
import { ensurePrivateDir } from "./private-dir.js";

type Env = Record<string, string | undefined>;

/** Where a local forward listens: this computer only, or every interface. */
export type ForwardBind = "localhost" | "lan";

export const FORWARD_BIND_HOSTS: Record<ForwardBind, string> = {
  localhost: "127.0.0.1",
  lan: "0.0.0.0",
};

/** One running local port forward, as saved in `forwards.json`. */
export interface PortForward {
  id: string;
  sandboxId: string;
  sandboxLabel: string;
  remotePort: number;
  localPort: number;
  bind: ForwardBind;
  pid: number;
  startedAt: string;
}

export interface StartForwardOptions {
  sandboxId: string;
  /** Shown in lists; defaults to the sandbox ID. */
  sandboxLabel?: string;
  remotePort: number;
  /** Omit to use the remote port, or the next free one. */
  localPort?: number;
  bind?: ForwardBind;
}

/** Process and network hooks, replaceable in tests. */
export interface ForwardDeps {
  spawn?: typeof nodeSpawn;
  isAlive?: (pid: number) => boolean;
  kill?: (pid: number) => Promise<void>;
  isPortFree?: (host: string, port: number) => Promise<boolean>;
  isListening?: (host: string, port: number) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  platform?: NodeJS.Platform;
  /** How long to wait for SSH to connect and listen. */
  startTimeoutMs?: number;
}

export class PortForwardError extends Error {
  override name = "PortForwardError";
}

const SSH_NOT_SET_UP =
  'SSH is not set up for this sandbox. Choose "Set up SSH" in the TUI first; local forwards use it.';
const PORT_SEARCH_LIMIT = 20;
/** Ports below this need root on macOS and Linux. */
const PRIVILEGED_PORT_LIMIT = 1024;
const PRIVILEGED_PORT_OFFSET = 8000;

export function getForwardsPath(env: Env = process.env): string {
  return join(getConfigDir(env), "forwards.json");
}

function getForwardLogDir(env: Env): string {
  return join(getConfigDir(env), "forwards");
}

function getForwardLogPath(id: string, env: Env): string {
  return join(getForwardLogDir(env), `${id}.log`);
}

function parsePort(value: string, label: string): number {
  if (!/^\d+$/.test(value)) {
    throw new PortForwardError(`${label} must be a number from 1 to 65535.`);
  }
  const port = Number(value);
  if (port < 1 || port > 65535) {
    throw new PortForwardError(`${label} must be a number from 1 to 65535.`);
  }
  return port;
}

/**
 * Parses `remote` or `remote:local`, e.g. `3000` or `80:8000`.
 * The first number is the sandbox's port, the second this computer's.
 */
export function parseForwardSpec(spec: string): { remotePort: number; localPort?: number } {
  const parts = spec.trim().split(":");
  if (parts.length === 1) {
    return { remotePort: parsePort(parts[0] ?? "", "The sandbox port") };
  }
  if (parts.length === 2) {
    return {
      remotePort: parsePort(parts[0] ?? "", "The sandbox port"),
      localPort: parsePort(parts[1] ?? "", "The local port"),
    };
  }
  throw new PortForwardError("Use <sandbox-port> or <sandbox-port>:<local-port>, e.g. 80:8000.");
}

export function parseForwardBind(value: string): ForwardBind {
  const normalized = value.trim().toLowerCase();
  if (normalized === "localhost" || normalized === "local" || normalized === "127.0.0.1") {
    return "localhost";
  }
  if (normalized === "lan" || normalized === "network" || normalized === "0.0.0.0") {
    return "lan";
  }
  throw new PortForwardError('--bind must be "localhost" or "lan".');
}

/** The `ssh` arguments for one forward, using lewdev's own ssh_config. */
export function buildForwardArgs(options: {
  configPath: string;
  alias: string;
  remotePort: number;
  localPort: number;
  bind: ForwardBind;
}): string[] {
  const host = FORWARD_BIND_HOSTS[options.bind];
  return [
    "-F",
    options.configPath.replaceAll("\\", "/"),
    "-N",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "BatchMode=yes",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=3",
    ...(options.bind === "lan" ? ["-o", "GatewayPorts=yes"] : []),
    "-L",
    `${host}:${options.localPort}:127.0.0.1:${options.remotePort}`,
    options.alias,
  ];
}

/** Low sandbox ports map to 8000+ locally where binding them needs root. */
export function preferredLocalPort(remotePort: number, platform: NodeJS.Platform): number {
  if (platform !== "win32" && remotePort < PRIVILEGED_PORT_LIMIT) {
    return remotePort + PRIVILEGED_PORT_OFFSET;
  }
  return remotePort;
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function defaultKill(pid: number): Promise<void> {
  if (process.platform === "win32") {
    // /T also ends the ProxyCommand that ssh started.
    await new Promise<void>((resolve) => {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () =>
        resolve(),
      );
    });
    return;
  }
  // ssh was started detached, so it leads its own process group with the ProxyCommand.
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
}

function defaultIsPortFree(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ host, port, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

function defaultIsListening(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: host === "0.0.0.0" ? "127.0.0.1" : host, port });
    const finish = (listening: boolean): void => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(1000, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function resolveDeps(deps: ForwardDeps): Required<ForwardDeps> {
  return {
    spawn: deps.spawn ?? nodeSpawn,
    isAlive: deps.isAlive ?? defaultIsAlive,
    kill: deps.kill ?? defaultKill,
    isPortFree: deps.isPortFree ?? defaultIsPortFree,
    isListening: deps.isListening ?? defaultIsListening,
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: deps.now ?? (() => new Date()),
    platform: deps.platform ?? process.platform,
    startTimeoutMs: deps.startTimeoutMs ?? 30_000,
  };
}

function isForward(value: unknown): value is PortForward {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.sandboxId === "string" &&
    typeof record.sandboxLabel === "string" &&
    typeof record.remotePort === "number" &&
    typeof record.localPort === "number" &&
    (record.bind === "localhost" || record.bind === "lan") &&
    typeof record.pid === "number" &&
    typeof record.startedAt === "string"
  );
}

async function readRecords(env: Env): Promise<PortForward[]> {
  let text: string;
  try {
    text = await readFile(getForwardsPath(env), "utf8");
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(text) as { forwards?: unknown };
    return Array.isArray(parsed.forwards) ? parsed.forwards.filter(isForward) : [];
  } catch {
    return [];
  }
}

async function writeRecords(records: PortForward[], env: Env): Promise<void> {
  const path = getForwardsPath(env);
  await ensurePrivateDir(getConfigDir(env));
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify({ version: 1, forwards: records }, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(tmp, path);
}

/** Running forwards, oldest first. Forwards whose ssh has exited are dropped. */
export async function listForwards(
  env: Env = process.env,
  deps: ForwardDeps = {},
): Promise<PortForward[]> {
  const { isAlive } = resolveDeps(deps);
  const records = await readRecords(env);
  const alive = records.filter((record) => isAlive(record.pid));
  if (alive.length !== records.length) {
    await writeRecords(alive, env);
    for (const record of records) {
      if (!alive.includes(record)) {
        await rm(getForwardLogPath(record.id, env), { force: true });
      }
    }
  }
  return alive.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

async function pickLocalPort(
  preferred: number,
  host: string,
  taken: ReadonlySet<number>,
  isPortFree: (host: string, port: number) => Promise<boolean>,
): Promise<number> {
  for (let port = preferred; port < preferred + PORT_SEARCH_LIMIT && port <= 65535; port += 1) {
    if (!taken.has(port) && (await isPortFree(host, port))) {
      return port;
    }
  }
  throw new PortForwardError(
    `No free local port between ${preferred} and ${preferred + PORT_SEARCH_LIMIT - 1}. Choose one with <sandbox-port>:<local-port>.`,
  );
}

async function readLogTail(id: string, env: Env): Promise<string> {
  const text = await readFile(getForwardLogPath(id, env), "utf8").catch(() => "");
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.slice(-3).join(" ");
}

/**
 * Starts `ssh -N -L` in the background for a sandbox port and saves it.
 * Resolves once the local port accepts connections. Starting the same
 * forward again returns the running one.
 */
export async function startForward(
  options: StartForwardOptions,
  env: Env = process.env,
  deps: ForwardDeps = {},
): Promise<PortForward> {
  const resolved = resolveDeps(deps);
  const bind = options.bind ?? "localhost";
  const host = FORWARD_BIND_HOSTS[bind];

  const block = await readDirectSshConfigBlock(options.sandboxId, env);
  if (!block) {
    throw new PortForwardError(SSH_NOT_SET_UP);
  }

  const running = await listForwards(env, deps);
  const same = running.find(
    (forward) =>
      forward.sandboxId === options.sandboxId &&
      forward.remotePort === options.remotePort &&
      forward.bind === bind &&
      (options.localPort === undefined || forward.localPort === options.localPort),
  );
  if (same) {
    return same;
  }

  const taken = new Set(running.map((forward) => forward.localPort));
  let localPort: number;
  if (options.localPort !== undefined) {
    if (taken.has(options.localPort) || !(await resolved.isPortFree(host, options.localPort))) {
      throw new PortForwardError(`Local port ${options.localPort} is already in use.`);
    }
    localPort = options.localPort;
  } else {
    localPort = await pickLocalPort(
      preferredLocalPort(options.remotePort, resolved.platform),
      host,
      taken,
      resolved.isPortFree,
    );
  }

  const id = `${sanitizeSandboxId(options.sandboxId)}-${options.remotePort}-${localPort}`;
  const args = buildForwardArgs({
    configPath: getSshConfigPath(env),
    alias: getDirectSshAlias(options.sandboxId),
    remotePort: options.remotePort,
    localPort,
    bind,
  });

  await ensurePrivateDir(getForwardLogDir(env));
  const log = openSync(getForwardLogPath(id, env), "w", 0o600);
  let spawnError: NodeJS.ErrnoException | null = null;
  let pid: number | undefined;
  try {
    const child = resolved.spawn("ssh", args, {
      detached: true,
      stdio: ["ignore", "ignore", log],
      windowsHide: true,
    });
    child.once("error", (error) => {
      spawnError = error as NodeJS.ErrnoException;
    });
    child.unref();
    pid = child.pid;
  } finally {
    closeSync(log);
  }
  if (pid === undefined) {
    // A failed spawn reports its error on a later tick.
    await new Promise((resolve) => setImmediate(resolve));
  }

  const deadline = Date.now() + resolved.startTimeoutMs;
  for (;;) {
    const failed = spawnError as NodeJS.ErrnoException | null;
    if (failed || pid === undefined) {
      throw new PortForwardError(
        failed?.code === "ENOENT"
          ? "ssh was not found. Install the OpenSSH client (on Windows it is an optional feature) and try again."
          : `Could not start ssh: ${failed?.message ?? "no process ID"}`,
      );
    }
    if (!resolved.isAlive(pid)) {
      const detail = await readLogTail(id, env);
      await rm(getForwardLogPath(id, env), { force: true });
      throw new PortForwardError(
        `Could not forward port ${options.remotePort}${detail ? `: ${detail}` : "."}`,
      );
    }
    if (await resolved.isListening(host, localPort)) {
      break;
    }
    if (Date.now() >= deadline) {
      await resolved.kill(pid);
      throw new PortForwardError(
        `Timed out waiting for the forward to port ${options.remotePort} to connect.`,
      );
    }
    await resolved.sleep(250);
  }

  const forward: PortForward = {
    id,
    sandboxId: options.sandboxId,
    sandboxLabel: options.sandboxLabel ?? options.sandboxId,
    remotePort: options.remotePort,
    localPort,
    bind,
    pid,
    startedAt: resolved.now().toISOString(),
  };
  await writeRecords([...(await readRecords(env)), forward], env);
  return forward;
}

async function stopRecords(
  matches: (forward: PortForward) => boolean,
  env: Env,
  deps: ForwardDeps,
): Promise<PortForward[]> {
  const { kill } = resolveDeps(deps);
  const running = await listForwards(env, deps);
  const stopped = running.filter(matches);
  for (const forward of stopped) {
    await kill(forward.pid);
    await rm(getForwardLogPath(forward.id, env), { force: true });
  }
  if (stopped.length > 0) {
    const remaining = (await readRecords(env)).filter(
      (record) => !stopped.some((forward) => forward.id === record.id),
    );
    await writeRecords(remaining, env);
  }
  return stopped;
}

/** Stops the forward with this ID or local port. Returns it, or null if none ran. */
export async function stopForward(
  target: { id: string } | { localPort: number },
  env: Env = process.env,
  deps: ForwardDeps = {},
): Promise<PortForward | null> {
  const stopped = await stopRecords(
    (forward) =>
      "id" in target ? forward.id === target.id : forward.localPort === target.localPort,
    env,
    deps,
  );
  return stopped[0] ?? null;
}

/** Stops every forward, or every forward of one sandbox. */
export async function stopAllForwards(
  sandboxId?: string,
  env: Env = process.env,
  deps: ForwardDeps = {},
): Promise<PortForward[]> {
  return stopRecords(
    (forward) => sandboxId === undefined || forward.sandboxId === sandboxId,
    env,
    deps,
  );
}

/** "localhost:8000" or "0.0.0.0:8000 (LAN)", for lists and messages. */
export function formatForwardAddress(forward: Pick<PortForward, "localPort" | "bind">): string {
  return forward.bind === "lan"
    ? `0.0.0.0:${forward.localPort} (LAN)`
    : `localhost:${forward.localPort}`;
}
