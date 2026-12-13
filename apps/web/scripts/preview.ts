/**
 * Serves the web UI against a fake AerolVM with demo sandboxes, for working
 * on the UI without a server:
 *
 *   bun apps/web/scripts/preview.ts [--port 7318]
 *
 * Plugins come from LEWDEV_PLUGIN_DIRS as usual; config lives in a
 * temporary directory that's deleted on exit.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LewdevApi } from "@lewdev/core";
import { PluginHost } from "@lewdev/host";
import { serve } from "@lewdev/server";

import { buildWeb } from "../build";

const now = Date.now();
const sandboxes = [
  {
    id: "sbx_7f3a91",
    name: "web-app",
    image: "ubuntu:24.04",
    status: "started",
    runtime: "docker",
    cpu: 2,
    memoryMB: 4096,
    diskGB: 20,
  },
  {
    id: "sbx_0c44de",
    name: "api",
    image: "node:22",
    status: "started",
    runtime: "firecracker",
    cpu: 4,
    memoryMB: 8192,
    diskGB: 40,
  },
  {
    id: "sbx_9e1b20",
    name: "scratch",
    image: "ubuntu:24.04",
    status: "stopped",
    runtime: "docker",
    cpu: 1,
    memoryMB: 1024,
    diskGB: 10,
  },
].map((sandbox, index) => ({
  ...sandbox,
  createdAt: new Date(now - index * 86_400_000).toISOString(),
  publicURL: "",
  exposedPorts: [],
}));

const fakeApi = {
  listSandboxes: async () => sandboxes,
  getSandbox: async (id: string) => {
    const found = sandboxes.find((sandbox) => sandbox.id === id);
    if (!found) throw new Error(`No sandbox ${id}.`);
    return found;
  },
  startSandbox: async (id: string) => {
    const found = sandboxes.find((sandbox) => sandbox.id === id);
    if (found) found.status = "started";
    return found;
  },
  stopSandbox: async (id: string) => {
    const found = sandboxes.find((sandbox) => sandbox.id === id);
    if (found) found.status = "stopped";
    return found;
  },
  restartSandbox: async (id: string) => sandboxes.find((sandbox) => sandbox.id === id),
  listSessions: async () => [],
  createSession: async () => ({ id: "ses_demo" }),
  attachSession: (
    _id: string,
    _session: string,
    options: { onStdout?: (chunk: Uint8Array) => void },
  ) => {
    const out = (text: string) => options.onStdout?.(new TextEncoder().encode(text));
    let line = "";
    setTimeout(() => out("Welcome to the lewdev preview shell (a fake).\r\n$ "), 50);
    let finish: (info: { code: number }) => void = () => {};
    return {
      write: (data: string) => {
        for (const char of data) {
          if (char === "\r") {
            out(`\r\nyou typed: ${line}\r\n$ `);
            line = "";
          } else if (char === "\u007f") {
            if (line) {
              line = line.slice(0, -1);
              out("\b \b");
            }
          } else {
            line += char;
            out(char);
          }
        }
      },
      resize: () => {},
      signal: () => {},
      close: () => finish({ code: 0 }),
      done: new Promise<{ code: number }>((resolve) => {
        finish = resolve;
      }),
    };
  },
} as unknown as LewdevApi;

const portIndex = process.argv.indexOf("--port");
const port = portIndex === -1 ? 7318 : Number(process.argv[portIndex + 1]);
const root = await mkdtemp(join(tmpdir(), "lewdev-web-preview-"));
const dirs = (process.env.LEWDEV_PLUGIN_DIRS ?? "").split(":").filter(Boolean);
const host = new PluginHost({
  version: "dev",
  api: fakeApi,
  profile: { name: "preview", apiUrl: "https://aerolvm.preview" },
  env: { XDG_CONFIG_HOME: root },
  extraPluginDirs: dirs,
});
await host.load();
const server = await serve({
  host,
  api: fakeApi,
  version: "preview",
  profile: { name: "preview", apiUrl: "https://aerolvm.preview" },
  assets: await buildWeb({ minify: false }),
  port,
});
console.log(server.loginUrl);
const stop = async () => {
  await server.stop();
  await host.dispose();
  await rm(root, { recursive: true, force: true });
  process.exit(0);
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
