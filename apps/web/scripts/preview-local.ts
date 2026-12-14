/**
 * The web UI against a sandbox on this machine, with the official plugins
 * from source: commands run with bash in a temporary directory, the real
 * lewdev-sandbox runs agentd, and agentd's scripted ACP agent stands in for
 * Claude Code. Needs Go, git and Node 22+.
 *
 *   bun apps/web/scripts/preview-local.ts [--port 7319]
 *
 * It seeds a git repository, a project with tasks and two conversations, one
 * waiting for an approval. Everything lives in a temporary directory that's
 * deleted on exit. Don't point it at anything you care about: the "sandbox"
 * is your machine, as your user.
 */
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { type LewdevApi, loadConfig, type SnapshotInfo, saveConfig } from "@lewdev/core";
import { CompanionManager, localCompanionSource, PluginHost } from "@lewdev/host";
import type { AgentsService, JsonObject, TasksService } from "@lewdev/plugin-api";
import { serve } from "@lewdev/server";

import { localSandbox } from "../../../packages/host/test/local-sandbox";
import { AGENTS } from "../../../plugins/coding-agents/src/specs";
import { buildWeb } from "../build";

const PLUGINS = ["agent-auth", "coding-agents", "tasks", "git"];
const portIndex = process.argv.indexOf("--port");
const port = portIndex === -1 ? 7319 : Number(process.argv[portIndex + 1]);

const local = await localSandbox({ fakeAgent: true });
const work = local.env.HOME as string;
const repo = join(work, "app");

// What prepare looks for, so nothing is downloaded.
const claude = AGENTS.find((agent) => agent.id === "claude-code")?.prepare;
if (!claude?.cli || !claude.adapter) throw new Error("claude-code has no CLI or adapter spec");
const executable = async (path: string, body: string) => {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
};
await executable(
  join(
    local.paths.lib,
    "agents/claude-code",
    claude.cli.version,
    "node_modules/.bin",
    claude.cli.bin,
  ),
  'echo "(the real claude would resume here)"; sleep 3600',
);
await executable(
  join(
    local.paths.lib,
    "acp/agentclientprotocol-claude-agent-acp",
    claude.adapter.version,
    "node_modules/.bin",
    claude.adapter.bin,
  ),
  `AGENTD_FAKE_ADAPTER=1 exec ${join(local.binDir, "fake-agent")} "$@"`,
);

// A repository with history and some changes.
await mkdir(repo, { recursive: true });
const git = (args: string) =>
  Bun.spawnSync(
    ["bash", "-c", `git -C ${repo} -c user.name=Preview -c user.email=preview@example.com ${args}`],
    { env: local.env },
  );
git("init -q -b main");
await writeFile(join(repo, "README.md"), "# app\n\nA demo repository.\n");
await writeFile(join(repo, "server.ts"), 'export function handler() {\n  return "ok";\n}\n');
git("add -A");
git("commit -q -m 'Start the app'");
await writeFile(
  join(repo, "server.ts"),
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the file's own template literal
  "export function handler(name: string) {\n  return `hello ${name}`;\n}\n",
);
await writeFile(join(repo, "notes.md"), "todo: tests\n");
git("switch -q -c feature/greeting");

const sandboxes = [
  {
    id: "sbx_local",
    name: "local",
    image: "this machine",
    status: "started",
    runtime: "docker",
    cpu: 2,
    memoryMB: 4096,
    diskGB: 20,
  },
].map((sandbox) => ({
  ...sandbox,
  createdAt: new Date().toISOString(),
  publicURL: "",
  exposedPorts: [],
  lifecycle: {},
}));
// Snapshots and new sandboxes live in memory; a new sandbox is another view of this machine.
type PreviewSandbox = (typeof sandboxes)[number];
let snapshots: SnapshotInfo[] = [
  {
    name: "base",
    image: "ubuntu:24.04",
    sourceSandboxID: "sbx_local",
    createdAt: new Date(Date.now() - 3 * 86400_000).toISOString(),
    cpu: 2,
    memoryMB: 4096,
    diskGB: 20,
  },
];
const snapshotNamed = (name: string) => {
  const found = snapshots.find((entry) => entry.name === name);
  if (!found) throw new Error(`There's no snapshot ${name}.`);
  return found;
};
const api = {
  ...local.api,
  listSandboxes: async () => sandboxes,
  getSandbox: async (id: string) => sandboxes.find((entry) => entry.id === id) ?? sandboxes[0],
  whoami: async () => ({ role: "admin", principalKind: "token", principalName: "preview" }),
  getRuntimeAvailability: async () => ({
    docker: { state: "available" },
    gvisor: { state: "off" },
    firecracker: { state: "unknown" },
  }),
  listSnapshots: async () => snapshots,
  getSnapshot: async (name: string) => snapshotNamed(name),
  deleteSnapshot: async (name: string) => {
    snapshotNamed(name);
    snapshots = snapshots.filter((entry) => entry.name !== name);
  },
  createSnapshot: async (id: string, name: string) => {
    if (snapshots.some((entry) => entry.name === name)) throw new Error(`${name} exists.`);
    const snapshot = {
      name,
      image: "this machine",
      sourceSandboxID: id,
      createdAt: new Date().toISOString(),
      cpu: 2,
      memoryMB: 4096,
      diskGB: 20,
    };
    snapshots = [...snapshots, snapshot];
    return snapshot;
  },
  registerSnapshot: async (input: { name: string; image?: string }) => {
    const snapshot = {
      name: input.name,
      image: input.image ?? "built from a Dockerfile",
      sourceSandboxID: "",
      createdAt: new Date().toISOString(),
    };
    snapshots = [...snapshots, snapshot];
    return snapshot;
  },
  createSandbox: async (input: {
    name?: string;
    image?: string;
    cpu?: number;
    memoryMB?: number;
    diskGB?: number;
  }) => {
    const sandbox: PreviewSandbox = {
      ...(sandboxes[0] as PreviewSandbox),
      id: `sbx_${sandboxes.length + 1}`,
      name: input.name ?? `sandbox-${sandboxes.length + 1}`,
      image: input.image ?? "a Dockerfile",
      status: "creating",
      cpu: input.cpu ?? 4,
      memoryMB: input.memoryMB ?? 8192,
      diskGB: input.diskGB ?? 40,
      createdAt: new Date().toISOString(),
    };
    sandboxes.push(sandbox);
    return { sandbox };
  },
} as unknown as LewdevApi;

const pluginDirs: string[] = [];
for (const id of PLUGINS) {
  const source = resolve(import.meta.dir, `../../../plugins/${id}`);
  const dir = join(local.root, "plugins", id);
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
  pluginDirs.push(dir);
}

// Two saved profiles for the profile menu; both talk to this same stand-in.
const configEnv = { XDG_CONFIG_HOME: join(local.root, "config") };
await saveConfig({ apiUrl: "https://aerolvm.preview", apiToken: "preview-token" }, configEnv, {
  profile: "preview",
});
await saveConfig({ apiUrl: "https://staging.aerolvm.preview", apiToken: "staging" }, configEnv, {
  profile: "staging",
  activate: false,
});
// New profile accepts any token but "bad", without contacting a server.
const probeServer = async (server: { apiToken: string }) => {
  if (server.apiToken === "bad") throw new Error("401 Unauthorized");
};
const profile = { name: "preview", apiUrl: "https://aerolvm.preview" };
const host = new PluginHost({
  version: "dev",
  api: api as never,
  core: api,
  profile,
  env: configEnv,
  extraPluginDirs: pluginDirs,
  probeServer,
});
const companions = new CompanionManager({
  api: api as never,
  source: localCompanionSource(local.binDir),
  host,
  paths: local.paths,
});
host.setCompanions(companions);
await host.load();

// Seed tasks and conversations.
const tasks = host.service<
  TasksService & {
    store: { createProject(input: JsonObject): unknown };
    create(input: JsonObject, actor?: JsonObject): { id: string };
  }
>("tasks");
const agents = host.service<AgentsService>("agents");
if (tasks && agents) {
  tasks.store.createProject({ key: "WEB", name: "Web app", defaultSandbox: "sbx_local" });
  tasks.create({
    title: "Greet people by name",
    body: "The handler should take a name.",
    projectId: "WEB",
    sandboxId: "sbx_local",
    status: "in_progress",
    priority: "high",
    tags: ["api"],
  });
  tasks.create({
    title: "Add tests for the handler",
    projectId: "WEB",
    sandboxId: "sbx_local",
    tags: ["tests"],
  });
  tasks.create(
    { title: "Set up CI", projectId: "WEB", status: "backlog", tags: ["ci", "agent"] },
    { kind: "agent", sandboxId: "sbx_local", agent: "claude-code" },
  );
  tasks.create({ title: "Write the README", status: "in_review" });
  const first = await agents.start("sbx_local", {
    agent: "claude-code",
    prompt: "hello",
    directory: repo,
  });
  const second = await agents.start("sbx_local", {
    agent: "claude-code",
    prompt: "plan",
    directory: repo,
  });
  await Bun.sleep(1500);
  await agents.send(second.id, "approve");
  console.error(`conversations: ${first.id} ${second.id}`);
}

const server = await serve({
  host,
  api,
  version: "preview",
  profile,
  assets: await buildWeb({ minify: false }),
  port,
  switchProfile: async (name) => {
    const loaded = await loadConfig(configEnv, { profile: name });
    const next = {
      name,
      apiUrl: loaded.config?.apiUrl ?? "https://aerolvm.preview",
    };
    const switched = new PluginHost({
      version: "dev",
      api: api as never,
      core: api,
      profile: next,
      env: configEnv,
      extraPluginDirs: pluginDirs,
      probeServer,
    });
    await switched.load();
    console.error(`switched to ${name}`);
    return { host: switched, api, profile: next };
  },
});
console.log(server.loginUrl);
const stop = async () => {
  const current = server.host;
  await server.stop();
  companions.dispose();
  await current.dispose();
  await local.dispose();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
