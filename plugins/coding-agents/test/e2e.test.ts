/**
 * coding-agents end to end, on this machine: the real host, the real
 * lewdev-sandbox (channel and agentd), and agentd's scripted ACP agent in
 * place of Claude Code's adapter. No network: the "installed" CLI and adapter
 * are put where prepare looks, and Node is this machine's.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { AgentsService, JsonObject, TranscriptView } from "@lewdev/plugin-api";

import {
  CompanionManager,
  localCompanionSource,
  PluginHost,
  ViewSession,
} from "../../../packages/host/src/index.js";
import {
  goAvailable,
  type LocalSandbox,
  localSandbox,
  until,
} from "../../../packages/host/test/local-sandbox.js";
import { AGENTS } from "../src/specs.js";

/** Node's major version, or 0 when node isn't installed (Bun throws then). */
const nodeMajor = ((): number => {
  try {
    const version = Bun.spawnSync(["node", "--version"], {
      stdout: "pipe",
      stderr: "ignore",
    }).stdout?.toString();
    return Number(version?.slice(1).split(".")[0] ?? 0) || 0;
  } catch {
    return 0;
  }
})();
const runnable = goAvailable && nodeMajor >= 22;

let local: LocalSandbox;
let host: PluginHost;
let manager: CompanionManager;

/** A plugin directory whose main re-exports the source, so no build is needed. */
async function sourcePlugin(root: string, id: string): Promise<string> {
  const source = resolve(import.meta.dir, `../../${id}`);
  const dir = join(root, "plugins", id);
  await mkdir(dir, { recursive: true });
  const manifest = JSON.parse(
    await Bun.file(join(source, "lewdev-plugin.json")).text(),
  ) as JsonObject;
  await writeFile(
    join(dir, "lewdev-plugin.json"),
    JSON.stringify({ ...manifest, main: "index.ts" }),
  );
  await writeFile(
    join(dir, "index.ts"),
    `export { default } from ${JSON.stringify(join(source, "src/index.ts"))};\n`,
  );
  return dir;
}

async function executable(path: string, body: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
}

beforeAll(async () => {
  if (!runnable) return;
  local = await localSandbox({ fakeAgent: true });
  const claude = AGENTS.find((agent) => agent.id === "claude-code")?.prepare;
  if (!claude?.cli || !claude.adapter) throw new Error("claude-code has no CLI or adapter spec");
  const lib = local.paths.lib;
  await executable(
    join(lib, "agents/claude-code", claude.cli.version, "node_modules/.bin", claude.cli.bin),
    'echo "claude $*"',
  );
  await executable(
    join(
      lib,
      "acp/agentclientprotocol-claude-agent-acp",
      claude.adapter.version,
      "node_modules/.bin",
      claude.adapter.bin,
    ),
    `AGENTD_FAKE_ADAPTER=1 exec ${join(local.binDir, "fake-agent")} "$@"`,
  );
  await mkdir(join(local.root, "work"));

  host = new PluginHost({
    version: "dev",
    api: local.api as never,
    profile: null,
    env: { XDG_CONFIG_HOME: join(local.root, "config") },
    extraPluginDirs: [
      await sourcePlugin(local.root, "agent-auth"),
      await sourcePlugin(local.root, "coding-agents"),
    ],
  });
  manager = new CompanionManager({
    api: local.api as never,
    source: localCompanionSource(local.binDir),
    host,
    paths: local.paths,
    reconnectMs: 200,
  });
  host.setCompanions(manager);
  await host.load();
}, 180_000);

/** Opens the conversation page as a frontend does and returns its rendered tree. */
async function conversationPage(
  conversation: string,
): Promise<{ view: TranscriptView; session: ViewSession }> {
  const session = new ViewSession(
    host,
    { pluginId: "coding-agents", viewId: "conversation" },
    { conversation },
  );
  await session.render();
  return { view: session.snapshot.tree as TranscriptView, session };
}

afterAll(async () => {
  manager?.dispose();
  await host?.dispose();
  await local?.dispose();
});

test.skipIf(!runnable)(
  "a conversation: prepare, prompt, stream, approve, store, terminal",
  async () => {
    const failed = host.plugins().filter((plugin) => plugin.state !== "active");
    expect(failed).toEqual([]);
    const agents = host.service<AgentsService>("agents");
    if (!agents) throw new Error("no agents service");

    // A first prompt: agentd prepares (finding what's "installed"), starts
    // the adapter and streams the turn; the host stores it.
    const started = await agents.start("sbx_1", {
      agent: "claude-code",
      prompt: "hello",
      directory: join(local.root, "work"),
    });
    await until(async () => (await agents.get(started.id))?.status === "idle", 20_000);
    expect(await agents.get(started.id)).toMatchObject({ title: "Greeting", status: "idle" });

    const { view, session: first } = await conversationPage(started.id);
    first.close();
    expect(view.entries.map((entry) => entry.kind)).toEqual(["user", "agent"]);
    expect(view.entries[1]).toMatchObject({ kind: "agent", text: "Hello" });

    // An approval: the turn waits, the transcript offers the options, and
    // answering lets it finish with the edit's diff.
    await agents.send(started.id, "approve");
    await until(async () => (await agents.get(started.id))?.status === "waiting", 20_000);
    const page = await conversationPage(started.id);
    let transcript = page.view;
    const approval = transcript.entries.find((entry) => entry.kind === "approval");
    if (approval?.kind !== "approval") throw new Error("no approval");
    const allow = approval.options.find((option) => option.title === "Allow");
    expect(allow?.args).toMatchObject({ option: "allow-once" });
    await page.session.action("reply", allow?.args);
    await until(async () => (await agents.get(started.id))?.status === "idle", 20_000);
    await page.session.render();
    transcript = page.session.snapshot.tree as TranscriptView;
    const tool = transcript.entries.find((entry) => entry.kind === "tool");
    expect(tool).toMatchObject({ kind: "tool", status: "completed", title: "Write a.txt" });
    expect(tool?.kind === "tool" && tool.diff?.[0]?.patch).toContain("+hi");
    const answered = transcript.entries.find((entry) => entry.kind === "approval");
    expect(answered?.kind === "approval" && answered.answer).toBe("Allow");

    // The conversation is stored here: it reads the same with the channel closed.
    manager.forget("sbx_1");
    await page.session.render();
    expect((page.session.snapshot.tree as TranscriptView).entries.length).toBe(
      transcript.entries.length,
    );

    // Open in terminal resumes the agent's own session in a PTY session.
    const result = await page.session.action("terminal", undefined);
    expect(result.terminal?.sandboxId).toBe("sbx_1");
    page.session.close();
    const session = local.sessions.at(-1);
    expect(session?.name).toBe("agent-claude-code-1");
    expect(session?.argv.join(" ")).toContain("--resume 'ses-fake'");
  },
  90_000,
);
