/**
 * A "sandbox" on this machine for integration tests: the HostApi runs
 * commands with bash and sessions as local processes, and lewdev-sandbox is
 * built from source with LEWDEV_HOME and LEWDEV_LIB_DIR in a temp dir.
 */
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { CompanionPaths } from "../src/index.js";

/**
 * Whether lewdev-sandbox can be built and run here. It's a Linux program (it
 * uses flock and Unix sockets) that these tests run on this machine, so they
 * need Go and a Unix host; on Windows, and without Go, they skip.
 */
export const goAvailable = ((): boolean => {
  if (process.platform === "win32") return false;
  try {
    return Bun.spawnSync(["go", "version"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
  } catch {
    // Bun throws, rather than failing the spawn, when go isn't on PATH.
    return false;
  }
})();
const arch = process.arch === "arm64" ? "arm64" : "amd64";
const SANDBOX_SOURCE = resolve(import.meta.dir, "../../../sandbox");

export interface LocalSandbox {
  root: string;
  /** Where localCompanionSource finds the built binary. */
  binDir: string;
  paths: CompanionPaths;
  env: Record<string, string>;
  api: Record<string, (...args: never[]) => unknown>;
  sessions: { id: string; name: string; argv: string[]; proc: Bun.Subprocess }[];
  uploads: () => number;
  sh(command: string): Bun.Subprocess<"pipe", "pipe", "pipe">;
  dispose(): Promise<void>;
}

/** Builds lewdev-sandbox (and, with `fakeAgent`, agentd's scripted ACP agent) into a temp dir. */
export async function localSandbox(
  options: { fakeAgent?: boolean; env?: Record<string, string> } = {},
): Promise<LocalSandbox> {
  const root = await mkdtemp(join(tmpdir(), "lwc-"));
  const binDir = join(root, "bin");
  const build = (args: string[]) => {
    const result = Bun.spawnSync(["go", ...args], {
      cwd: SANDBOX_SOURCE,
      env: { ...process.env, CGO_ENABLED: "0" },
      stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(`go ${args[0]} failed: ${result.stderr.toString()}`);
  };
  build(["build", "-o", join(binDir, `lewdev-sandbox-linux-${arch}`), "./cmd/lewdev-sandbox"]);
  if (options.fakeAgent)
    build(["test", "-c", "-o", join(binDir, "fake-agent"), "./internal/agentd"]);

  const paths: CompanionPaths = { lib: join(root, "lib"), home: join(root, "home"), binLink: null };
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: join(root, "user"),
    LEWDEV_HOME: paths.home,
    LEWDEV_LIB_DIR: paths.lib,
    LEWDEV_ENV_FILE: "none",
    ...options.env,
  };
  await mkdir(env.HOME as string, { recursive: true });
  const processes: Bun.Subprocess[] = [];
  const sessions: LocalSandbox["sessions"] = [];
  let uploads = 0;

  const sh = (command: string) => {
    const proc = Bun.spawn(["bash", "-c", command], {
      env,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "pipe",
    });
    processes.push(proc);
    return proc;
  };

  const api = {
    async listSandboxes() {
      return [await api.getSandbox("sbx_1")];
    },
    async getSandbox(id: string) {
      return { id, name: "local", status: "running" };
    },
    async exec(_id: string, command: string) {
      const proc = sh(command);
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { stdout, stderr, exitCode, timedOut: false };
    },
    async execStream(
      _id: string,
      options: {
        command: string;
        onStdout?: (chunk: Uint8Array) => void;
        onStderr?: (chunk: Uint8Array) => void;
      },
    ) {
      const proc = sh(options.command);
      void pump(proc.stdout, (chunk) => options.onStdout?.(chunk));
      void pump(proc.stderr, (chunk) => options.onStderr?.(chunk));
      return {
        write: (data: string | Uint8Array) => {
          proc.stdin.write(data);
          proc.stdin.flush();
        },
        close: () => {
          try {
            proc.stdin.end();
          } catch {}
          proc.kill();
        },
        signal: () => {},
        done: proc.exited.then((code) => ({ code })),
      };
    },
    async uploadFile(
      _id: string,
      path: string,
      data: string | Uint8Array,
      options: { mode?: number } = {},
    ) {
      uploads++;
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data);
      if (options.mode) await chmod(path, options.mode);
    },
    async downloadFile(_id: string, path: string) {
      return new Uint8Array(await readFile(path));
    },
    async fileExists(_id: string, path: string) {
      return stat(path).then(
        () => true,
        () => false,
      );
    },
    async makeDir(_id: string, path: string) {
      await mkdir(path, { recursive: true });
    },
    async deleteFile(_id: string, path: string) {
      await rm(path, { recursive: true, force: true });
    },
    async listSessions() {
      return sessions.map((session) => ({
        id: session.id,
        name: session.name,
        status: session.proc.exitCode === null ? "running" : "exited",
        pty: true,
        createdAt: new Date().toISOString(),
      }));
    },
    async createSession(_id: string, options: { name: string; argv: string[]; workDir?: string }) {
      const proc = Bun.spawn(options.argv, {
        env,
        cwd: options.workDir?.startsWith(root) ? options.workDir : root,
        stdout: "ignore",
        stderr: "ignore",
        stdin: "ignore",
      });
      processes.push(proc);
      const session = {
        id: `ses_${sessions.length + 1}`,
        name: options.name,
        argv: options.argv,
        proc,
      };
      sessions.push(session);
      return { id: session.id, name: session.name, status: "running", pty: true, createdAt: "" };
    },
    async deleteSession(_id: string, sessionId: string) {
      sessions.find((session) => session.id === sessionId)?.proc.kill();
    },
    async sessionLog() {
      return new Uint8Array();
    },
  };

  return {
    root,
    binDir,
    paths,
    env,
    api: api as unknown as LocalSandbox["api"],
    sessions,
    uploads: () => uploads,
    sh,
    async dispose() {
      // Wait for them to exit: agentd writes its state as it stops.
      for (const proc of processes) proc.kill();
      await Promise.race([Promise.all(processes.map((proc) => proc.exited)), Bun.sleep(5_000)]);
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

async function pump(
  stream: ReadableStream<Uint8Array>,
  onChunk: (chunk: Uint8Array) => void,
): Promise<void> {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    onChunk(value);
  }
}

export async function until(
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  const start = Date.now();
  while (!(await condition())) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out");
    await Bun.sleep(50);
  }
}
