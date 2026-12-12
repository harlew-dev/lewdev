import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { writeSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildForwardArgs,
  type ForwardDeps,
  formatForwardAddress,
  getForwardsPath,
  listForwards,
  PortForwardError,
  parseForwardBind,
  parseForwardSpec,
  preferredLocalPort,
  startForward,
  stopAllForwards,
  stopForward,
  writeDirectSshConfigBlock,
} from "../src/index.js";

let root = "";
let env: Record<string, string> = {};
const posixModes = process.platform !== "win32";

// Windows directory protection shells out to PowerShell, which can be slow to start.
setDefaultTimeout(30_000);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lewdev-forward-"));
  env = { XDG_CONFIG_HOME: root };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setUpSsh(sandboxId = "sb-abc"): Promise<void> {
  await writeDirectSshConfigBlock(
    {
      alias: `lewdev-${sandboxId}`,
      mode: "private",
      keyPath: join(root, "key"),
      knownHostsPath: join(root, "known_hosts"),
      proxyCommand: `lewdev ssh-proxy ${sandboxId}`,
      hostKeyAlias: `lewdev-${sandboxId}`,
    },
    env,
  );
}

interface FakeProcesses {
  deps: ForwardDeps;
  spawned: { command: string; args: string[] }[];
  alive: Set<number>;
  killed: number[];
  busyPorts: Set<number>;
}

/** Fake ssh: each spawn gets a new PID that is alive and listening until killed. */
function fakeProcesses(
  options: { failWith?: string; listen?: boolean; spawnError?: string } = {},
): FakeProcesses {
  const spawned: { command: string; args: string[] }[] = [];
  const alive = new Set<number>();
  const killed: number[] = [];
  const busyPorts = new Set<number>();
  let nextPid = 4000;

  const fakeSpawn = ((command: string, args: string[], spawnOptions: { stdio: unknown[] }) => {
    spawned.push({ command, args });
    const child = new EventEmitter() as EventEmitter & { pid?: number; unref(): void };
    child.unref = () => {};
    if (options.spawnError) {
      const error = Object.assign(new Error("spawn ssh ENOENT"), { code: options.spawnError });
      queueMicrotask(() => child.emit("error", error));
      return child;
    }
    child.pid = nextPid;
    nextPid += 1;
    if (options.failWith) {
      writeSync(spawnOptions.stdio[2] as number, `${options.failWith}\n`);
    } else {
      alive.add(child.pid);
    }
    return child;
  }) as unknown as typeof spawn;

  return {
    spawned,
    alive,
    killed,
    busyPorts,
    deps: {
      spawn: fakeSpawn,
      isAlive: (pid) => alive.has(pid),
      kill: async (pid) => {
        killed.push(pid);
        alive.delete(pid);
      },
      isPortFree: async (_host, port) => !busyPorts.has(port),
      isListening: async () => options.listen ?? true,
      sleep: async () => {},
      now: () => new Date("2026-12-12T12:00:00Z"),
      platform: "linux",
      startTimeoutMs: 0,
    },
  };
}

describe("parseForwardSpec", () => {
  test("reads a single sandbox port", () => {
    expect(parseForwardSpec("3000")).toEqual({ remotePort: 3000 });
  });

  test("reads sandbox:local", () => {
    expect(parseForwardSpec("80:8000")).toEqual({ remotePort: 80, localPort: 8000 });
  });

  test("refuses ports out of range and malformed specs", () => {
    for (const spec of ["0", "65536", "abc", "80:", ":80", "1:2:3", "-1", "80:8000x"]) {
      expect(() => parseForwardSpec(spec)).toThrow(PortForwardError);
    }
  });
});

describe("parseForwardBind", () => {
  test("accepts localhost and lan spellings", () => {
    expect(parseForwardBind("localhost")).toBe("localhost");
    expect(parseForwardBind("127.0.0.1")).toBe("localhost");
    expect(parseForwardBind("LAN")).toBe("lan");
    expect(parseForwardBind("0.0.0.0")).toBe("lan");
  });

  test("refuses anything else", () => {
    expect(() => parseForwardBind("192.168.1.5")).toThrow(PortForwardError);
  });
});

describe("buildForwardArgs", () => {
  test("binds to loopback and uses lewdev's ssh_config", () => {
    const args = buildForwardArgs({
      configPath: "C:\\Users\\me\\.config\\lewdev\\ssh_config",
      alias: "lewdev-sb-abc",
      remotePort: 80,
      localPort: 8000,
      bind: "localhost",
    });
    expect(args.slice(0, 3)).toEqual(["-F", "C:/Users/me/.config/lewdev/ssh_config", "-N"]);
    expect(args).toContain("ExitOnForwardFailure=yes");
    expect(args).toContain("BatchMode=yes");
    expect(args).not.toContain("GatewayPorts=yes");
    expect(args.slice(-3)).toEqual(["-L", "127.0.0.1:8000:127.0.0.1:80", "lewdev-sb-abc"]);
  });

  test("lan binds every interface", () => {
    const args = buildForwardArgs({
      configPath: "/tmp/ssh_config",
      alias: "lewdev-sb-abc",
      remotePort: 3000,
      localPort: 3000,
      bind: "lan",
    });
    expect(args).toContain("GatewayPorts=yes");
    expect(args).toContain("0.0.0.0:3000:127.0.0.1:3000");
  });
});

describe("preferredLocalPort", () => {
  test("maps privileged ports to 8000+ outside Windows", () => {
    expect(preferredLocalPort(80, "linux")).toBe(8080);
    expect(preferredLocalPort(443, "darwin")).toBe(8443);
    expect(preferredLocalPort(80, "win32")).toBe(80);
    expect(preferredLocalPort(3000, "linux")).toBe(3000);
  });
});

describe("startForward", () => {
  test("refuses a sandbox without SSH set up", async () => {
    const fake = fakeProcesses();
    await expect(
      startForward({ sandboxId: "sb-abc", remotePort: 3000 }, env, fake.deps),
    ).rejects.toThrow(/Set up SSH/);
    expect(fake.spawned).toHaveLength(0);
  });

  test("starts ssh in the background and saves the forward privately", async () => {
    await setUpSsh();
    const fake = fakeProcesses();
    const forward = await startForward(
      { sandboxId: "sb-abc", sandboxLabel: "web", remotePort: 3000 },
      env,
      fake.deps,
    );

    expect(forward).toMatchObject({
      id: "sb-abc-3000-3000",
      sandboxLabel: "web",
      remotePort: 3000,
      localPort: 3000,
      bind: "localhost",
      pid: 4000,
      startedAt: "2026-12-12T12:00:00.000Z",
    });
    expect(fake.spawned[0]?.command).toBe("ssh");
    expect(fake.spawned[0]?.args).toContain("127.0.0.1:3000:127.0.0.1:3000");
    expect(await listForwards(env, fake.deps)).toEqual([forward]);
    if (posixModes) {
      expect((await stat(getForwardsPath(env))).mode & 0o777).toBe(0o600);
    }
  });

  test("uses the requested local port and maps 80 to 8080 by default", async () => {
    await setUpSsh();
    const fake = fakeProcesses();
    const mapped = await startForward({ sandboxId: "sb-abc", remotePort: 80 }, env, fake.deps);
    const chosen = await startForward(
      { sandboxId: "sb-abc", remotePort: 5432, localPort: 15432 },
      env,
      fake.deps,
    );
    expect(mapped.localPort).toBe(8080);
    expect(chosen.localPort).toBe(15432);
  });

  test("skips busy local ports and ports other forwards hold", async () => {
    await setUpSsh();
    const fake = fakeProcesses();
    fake.busyPorts.add(3000);
    const first = await startForward({ sandboxId: "sb-abc", remotePort: 3000 }, env, fake.deps);
    const second = await startForward(
      { sandboxId: "sb-abc", remotePort: 3000, bind: "lan" },
      env,
      fake.deps,
    );
    expect(first.localPort).toBe(3001);
    expect(second.localPort).toBe(3002);
  });

  test("refuses a requested local port that is in use", async () => {
    await setUpSsh();
    const fake = fakeProcesses();
    fake.busyPorts.add(8000);
    await expect(
      startForward({ sandboxId: "sb-abc", remotePort: 80, localPort: 8000 }, env, fake.deps),
    ).rejects.toThrow("Local port 8000 is already in use.");
  });

  test("returns the running forward instead of starting a second one", async () => {
    await setUpSsh();
    const fake = fakeProcesses();
    const first = await startForward({ sandboxId: "sb-abc", remotePort: 3000 }, env, fake.deps);
    const again = await startForward({ sandboxId: "sb-abc", remotePort: 3000 }, env, fake.deps);
    expect(again).toEqual(first);
    expect(fake.spawned).toHaveLength(1);
  });

  test("reports ssh's own error when it exits early", async () => {
    await setUpSsh();
    const fake = fakeProcesses({ failWith: "bind [127.0.0.1]:3000: Address already in use" });
    await expect(
      startForward({ sandboxId: "sb-abc", remotePort: 3000 }, env, fake.deps),
    ).rejects.toThrow("Could not forward port 3000: bind [127.0.0.1]:3000: Address already in use");
    expect(await listForwards(env, fake.deps)).toEqual([]);
  });

  test("explains a missing ssh binary", async () => {
    await setUpSsh();
    const fake = fakeProcesses({ spawnError: "ENOENT" });
    await expect(
      startForward({ sandboxId: "sb-abc", remotePort: 3000 }, env, fake.deps),
    ).rejects.toThrow(/ssh was not found/);
  });

  test("stops ssh and gives up when the port never listens", async () => {
    await setUpSsh();
    const fake = fakeProcesses({ listen: false });
    await expect(
      startForward({ sandboxId: "sb-abc", remotePort: 3000 }, env, fake.deps),
    ).rejects.toThrow(/Timed out/);
    expect(fake.killed).toEqual([4000]);
    expect(await listForwards(env, fake.deps)).toEqual([]);
  });
});

describe("listForwards and stopping", () => {
  test("drops forwards whose ssh has exited", async () => {
    await setUpSsh();
    const fake = fakeProcesses();
    const first = await startForward({ sandboxId: "sb-abc", remotePort: 3000 }, env, fake.deps);
    const second = await startForward({ sandboxId: "sb-abc", remotePort: 4000 }, env, fake.deps);
    fake.alive.delete(first.pid);
    expect(await listForwards(env, fake.deps)).toEqual([second]);
    const saved = JSON.parse(await readFile(getForwardsPath(env), "utf8")) as {
      forwards: unknown[];
    };
    expect(saved.forwards).toHaveLength(1);
  });

  test("stops one forward by local port", async () => {
    await setUpSsh();
    const fake = fakeProcesses();
    const forward = await startForward({ sandboxId: "sb-abc", remotePort: 3000 }, env, fake.deps);
    expect(await stopForward({ localPort: 3000 }, env, fake.deps)).toEqual(forward);
    expect(fake.killed).toEqual([forward.pid]);
    expect(await listForwards(env, fake.deps)).toEqual([]);
    expect(await stopForward({ localPort: 3000 }, env, fake.deps)).toBeNull();
  });

  test("stops every forward of one sandbox", async () => {
    await setUpSsh("sb-abc");
    await setUpSsh("sb-def");
    const fake = fakeProcesses();
    await startForward({ sandboxId: "sb-abc", remotePort: 3000 }, env, fake.deps);
    const other = await startForward({ sandboxId: "sb-def", remotePort: 4000 }, env, fake.deps);
    await startForward({ sandboxId: "sb-abc", remotePort: 5000 }, env, fake.deps);
    expect(await stopAllForwards("sb-abc", env, fake.deps)).toHaveLength(2);
    expect(await listForwards(env, fake.deps)).toEqual([other]);
  });

  test("ignores a corrupt forwards file", async () => {
    const fake = fakeProcesses();
    await setUpSsh();
    await Bun.write(getForwardsPath(env), "{not json");
    expect(await listForwards(env, fake.deps)).toEqual([]);
  });
});

describe("formatForwardAddress", () => {
  test("shows where to connect", () => {
    expect(formatForwardAddress({ localPort: 8000, bind: "localhost" })).toBe("localhost:8000");
    expect(formatForwardAddress({ localPort: 8000, bind: "lan" })).toBe("0.0.0.0:8000 (LAN)");
  });
});
