import { describe, expect, test } from "bun:test";

import { formatForwardTable, runSandboxCli } from "../src/cli.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: { write: (chunk: string | Uint8Array) => out.push(String(chunk)) },
      stderr: { write: (chunk: string | Uint8Array) => err.push(String(chunk)) },
    },
    out,
    err,
  };
}

describe("lewdev forward", () => {
  test("formats running forwards as a table", () => {
    const table = formatForwardTable([
      {
        id: "sb-abc-80-8080",
        sandboxId: "sb-abc",
        sandboxLabel: "web",
        remotePort: 80,
        localPort: 8080,
        bind: "localhost",
        pid: 1,
        startedAt: "2026-12-12T12:00:00.000Z",
      },
      {
        id: "sb-abc-5432-5432",
        sandboxId: "sb-abc",
        sandboxLabel: "database",
        remotePort: 5432,
        localPort: 5432,
        bind: "lan",
        pid: 2,
        startedAt: "2026-12-12T12:00:01.000Z",
      },
    ]);
    expect(table.split("\n")).toEqual([
      "LOCAL               SANDBOX   PORT",
      "localhost:8080      web       80",
      "0.0.0.0:5432 (LAN)  database  5432",
    ]);
  });

  test("prints usage without arguments", async () => {
    const { io, err } = capture();
    expect(await runSandboxCli(["forward"], io)).toBe(1);
    expect(err.join("")).toContain("lewdev forward <sandbox> <sandbox-port>[:<local-port>]");
  });

  test("rejects a bad port spec and bind before contacting the server", async () => {
    const bad = capture();
    expect(await runSandboxCli(["forward", "web", "80:x"], bad.io)).toBe(1);
    expect(bad.err.join("")).toContain("The local port must be a number");

    const bind = capture();
    expect(await runSandboxCli(["forward", "web", "80", "--bind", "10.0.0.5"], bind.io)).toBe(1);
    expect(bind.err.join("")).toContain('--bind must be "localhost" or "lan".');
  });

  test("stop needs a local port or --all", async () => {
    const { io, err } = capture();
    expect(await runSandboxCli(["forward", "stop", "web"], io)).toBe(1);
    expect(err.join("")).toContain("lewdev forward stop <local-port> | --all");
  });
});
