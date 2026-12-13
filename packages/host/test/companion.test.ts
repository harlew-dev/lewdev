/**
 * The companion against the real lewdev-sandbox binary, run locally: the
 * "sandbox" API runs commands with bash and sessions as local processes,
 * with LEWDEV_HOME and LEWDEV_LIB_DIR pointing into a temp dir.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { CompanionManager, localCompanionSource, PluginHost } from "../src/index.js";
import { goAvailable, type LocalSandbox, localSandbox, until } from "./local-sandbox.js";

let local: LocalSandbox;
let host: PluginHost;
const toolCalls: { input: unknown; caller: unknown }[] = [];

const PLUGIN = `
export default {
  agentTools: [{
    name: "note_add",
    description: "Add a note.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    offline: "queue",
    run: async (ctx, input, caller) => { globalThis.__notes.push({ input, caller }); return { saved: true, text: input.text }; },
  }],
};
`;

beforeAll(async () => {
  if (!goAvailable) return;
  local = await localSandbox();
  const pluginDir = join(local.root, "plugin");
  await mkdir(pluginDir);
  await writeFile(
    join(pluginDir, "lewdev-plugin.json"),
    JSON.stringify({
      id: "notes",
      name: "Notes",
      version: "1.0.0",
      apiVersion: 0,
      main: "index.js",
      permissions: ["agentTools"],
    }),
  );
  await writeFile(join(pluginDir, "index.js"), PLUGIN);
  (globalThis as { __notes?: unknown[] }).__notes = toolCalls;
  host = new PluginHost({
    version: "dev",
    api: null,
    profile: null,
    env: { XDG_CONFIG_HOME: join(local.root, "config") },
    extraPluginDirs: [pluginDir],
  });
  await host.load();
}, 120_000);

afterAll(async () => {
  await host?.dispose();
  await local?.dispose();
});

test.skipIf(!goAvailable)(
  "installs, starts agentd, connects, answers tool calls and drains the outbox",
  async () => {
    const source = localCompanionSource(local.binDir);
    const manager = new CompanionManager({
      api: local.api as never,
      source,
      host,
      paths: local.paths,
      reconnectMs: 200,
    });
    const companion = manager.handle("sbx_1");

    const status = await companion.ensure();
    expect(status.connected).toBe(true);
    expect(status.version).toStartWith("dev-");
    expect((await readFile(join(local.paths.lib, "VERSION"), "utf8")).trim()).toBe(
      status.version ?? "",
    );
    expect((await stat(join(local.paths.lib, "lewdev-sandbox"))).mode & 0o111).toBeTruthy();
    const tools = JSON.parse(await readFile(join(local.paths.home, "tools.json"), "utf8"));
    expect(tools.tools[0]).toMatchObject({ name: "note_add", offline: "queue" });
    const mcp = JSON.parse(await readFile(join(local.paths.home, "mcp.json"), "utf8"));
    expect(mcp.mcpServers.lewdev.args).toEqual(["mcp"]);

    // The daemon starts in its own session; wait for its socket.
    await until(async () =>
      stat(join(local.paths.home, "agentd.sock")).then(
        () => true,
        () => false,
      ),
    );
    const response = await companion.command({ command: "status" });
    expect(response.ok).toBe(true);

    // An agent's tool call goes daemon → channel → host → plugin.
    const call = local.sh(
      `${local.paths.lib}/lewdev-sandbox tools call note_add '{"text":"hello"}'`,
    );
    const output = await new Response(call.stdout).text();
    expect(await call.exited).toBe(0);
    expect(JSON.parse(output)).toEqual({ saved: true, text: "hello" });
    expect(toolCalls[0]).toMatchObject({
      input: { text: "hello" },
      caller: { sandboxId: "sbx_1" },
    });

    // Offline: the call is queued, then run when lewdev reconnects.
    manager.forget("sbx_1");
    await Bun.sleep(300);
    const queued = local.sh(
      `${local.paths.lib}/lewdev-sandbox tools call note_add '{"text":"later"}'`,
    );
    const queuedOutput = JSON.parse(await new Response(queued.stdout).text());
    expect(queuedOutput.queued).toBe(true);
    expect(toolCalls).toHaveLength(1);

    const uploadsBefore = local.uploads();
    const again = manager.handle("sbx_1");
    await again.ensure();
    await until(() => toolCalls.length === 2);
    expect(toolCalls[1]).toMatchObject({ input: { text: "later" } });
    await until(
      async () =>
        (await readFile(join(local.paths.home, "outbox.jsonl"), "utf8").catch(() => "")).trim() ===
        "",
    );
    // Same build: only tools.json and mcp.json were written again.
    expect(local.uploads() - uploadsBefore).toBe(2);
    expect(local.sessions.filter((session) => session.name === "lewdev-agentd")).toHaveLength(1);

    await again.writeCache("notes/list.json", { notes: ["a"] });
    expect(
      JSON.parse(await readFile(join(local.paths.home, "cache/notes/list.json"), "utf8")),
    ).toEqual({
      notes: ["a"],
    });
    await expect(again.writeCache("../escape.json", {})).rejects.toThrow("Bad cache path");
    manager.dispose();
  },
  60_000,
);
