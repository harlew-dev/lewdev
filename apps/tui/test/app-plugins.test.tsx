import { afterAll, beforeAll, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LewdevApi, type SandboxInfo } from "@lewdev/core";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot } from "@opentui/react";
import { act } from "react";

import { App } from "../src/app";

const SANDBOX: SandboxInfo = {
  id: "sbx_1",
  name: "web",
  image: "base",
  status: "started",
  cpu: 1,
  memoryMB: 1024,
  diskGB: 10,
  createdAt: new Date().toISOString(),
  exposedPorts: [],
  runtime: "docker",
  publicURL: "",
} as unknown as SandboxInfo;

const PLUGIN = `
export default {
  views: [
    { id: "board", title: "Board", placement: "home-tab", render: () => ({ type: "list", items: [{ id: "x", title: "home tab item" }] }) },
    { id: "notes", title: "Notes", placement: "sandbox-tab", render: (ctx, s, p) => ({ type: "detail", markdown: "notes for " + p.sandboxId }) },
  ],
  actions: [{ id: "ping", title: "Ping", scope: "sandbox", run: async () => ({ toast: { message: "pong", tone: "ok" } }) }],
};
`;

let root = "";

/** Waits in real time for a frame; plugin views render asynchronously. */
async function frameWith(
  setup: Awaited<ReturnType<typeof createTestRenderer>>,
  predicate: (frame: string) => boolean,
  timeoutMs = 4000,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    if (predicate(frame)) return;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out; last frame:\n${frame}`);
    }
    await Bun.sleep(20);
  }
}
const originalFromConfig = LewdevApi.fromConfig;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "lewdev-app-plugins-"));
  const configDir = join(root, "lewdev");
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await writeFile(
    join(configDir, "config.json"),
    JSON.stringify({
      version: 2,
      activeProfile: "demo",
      profiles: { demo: { apiUrl: "https://aerolvm.test", apiToken: "not-a-secret" } },
    }),
    { mode: 0o600 },
  );
  const pluginDir = join(root, "plugin");
  await mkdir(pluginDir);
  await writeFile(
    join(pluginDir, "lewdev-plugin.json"),
    JSON.stringify({ id: "demo", name: "Demo", version: "1.0.0", apiVersion: 0, main: "index.js" }),
  );
  await writeFile(join(pluginDir, "index.js"), PLUGIN);
  process.env.XDG_CONFIG_HOME = root;
  process.env.LEWDEV_NO_UPDATE_CHECK = "1";
  process.env.LEWDEV_PLUGIN_DIRS = pluginDir;
  delete process.env.SB_API_URL;
  delete process.env.SB_API_TOKEN;
  delete process.env.LEWDEV_PROFILE;
  const fake = {
    listSandboxes: async () => [SANDBOX],
    getSandbox: async () => ({
      ...SANDBOX,
      osUser: "root",
      updatedAt: SANDBOX.createdAt,
      lastActiveAt: SANDBOX.createdAt,
      lifecycle: {},
      tags: {},
    }),
    listSnapshots: async () => [
      {
        name: "golden",
        image: "ubuntu:24.04",
        sourceSandboxID: SANDBOX.id,
        createdAt: SANDBOX.createdAt,
        cpu: 2,
      },
    ],
    getSnapshot: async (name: string) => ({
      name,
      image: "ubuntu:24.04",
      sourceSandboxID: SANDBOX.id,
      createdAt: SANDBOX.createdAt,
      cpu: 2,
    }),
    whoami: async () => ({ id: "u", email: "", role: "owner" }),
    listApiTokens: async () => [],
    getRuntimeAvailability: async () => ({ runtimes: [] }),
    listSessions: async () => [],
    getNetworkUsage: async () => null,
  };
  LewdevApi.fromConfig = () => fake as unknown as LewdevApi;
});

afterAll(async () => {
  LewdevApi.fromConfig = originalFromConfig;
  delete process.env.LEWDEV_PLUGIN_DIRS;
  await rm(root, { recursive: true, force: true });
});

test("plugin home tabs, the Plugins tab and sandbox entries appear in the app", async () => {
  const setup = await createTestRenderer({ width: 120, height: 80 });
  const reactRoot = createRoot(setup.renderer);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  act(() => {
    reactRoot.render(<App />);
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await frameWith(setup, (frame) => frame.includes("Board") && frame.includes("Plugins"));
    // Tab 4 is the plugin's home tab.
    setup.mockInput.pressKey("4");
    await frameWith(setup, (frame) => frame.includes("home tab item"));
    // Tab 5 is Plugins.
    setup.mockInput.pressKey("5");
    await frameWith(setup, (frame) => frame.includes("Demo") && frame.includes("linked"));
    // Back to sandboxes, open the sandbox, find the Development group.
    setup.mockInput.pressKey("1");
    await frameWith(setup, (frame) => frame.includes("web"));
    setup.mockInput.pressEnter();
    await frameWith(setup, (frame) => frame.includes("Development") && frame.includes("Notes"));
  } finally {
    reactRoot.unmount();
    await setup.dispose();
  }
});

test("Snapshots and New sandbox are the built-in views", async () => {
  const setup = await createTestRenderer({ width: 120, height: 80 });
  const reactRoot = createRoot(setup.renderer);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  act(() => {
    reactRoot.render(<App />);
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await frameWith(setup, (frame) => frame.includes("Snapshots") && frame.includes("Plugins"));
    // Tab 2 is Snapshots, drawn from the shared view.
    setup.mockInput.pressKey("2");
    await frameWith(setup, (frame) => frame.includes("› golden") && frame.includes("Newest first"));
    setup.mockInput.pressEnter();
    await frameWith(setup, (frame) => frame.includes("New sandbox from snapshot"));
    setup.mockInput.pressKey("n");
    await frameWith(
      setup,
      (frame) => frame.includes("New sandbox") && frame.includes("The snapshot's size"),
    );
    // From the sandbox list, n opens the same form.
    setup.mockInput.pressEscape();
    await frameWith(setup, (frame) => frame.includes("Delete snapshot"));
    setup.mockInput.pressEscape();
    await frameWith(setup, (frame) => frame.includes("Newest first"));
    setup.mockInput.pressKey("1");
    await frameWith(setup, (frame) => frame.includes("+ New sandbox"));
    setup.mockInput.pressKey("n");
    await frameWith(setup, (frame) => frame.includes("Stop when idle"));
  } finally {
    reactRoot.unmount();
    await setup.dispose();
  }
});
