import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type NavigateOutcome, PluginHost } from "@lewdev/host";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot } from "@opentui/react";
import { act } from "react";

import { PluginViewScreen } from "../src/screens/plugin-view";

const PLUGIN = `
export default {
  views: [
    {
      id: "items", title: "Items", placement: "sandbox-tab", initialState: { done: [] },
      render: (ctx, state) => ({
        type: "list",
        items: ["alpha", "beta"].map((name) => ({
          id: name, title: name, badges: state.done.includes(name) ? [{ text: "done", tone: "ok" }] : [],
          actions: [{ id: "open", title: "Open", args: { name } }, { id: "finish", title: "Finish", shortcut: "f", args: { name } }],
        })),
        actions: [
          { id: "new", title: "New item", shortcut: "n" },
          { id: "wipe", title: "Wipe", shortcut: "w", style: "destructive", confirm: { title: "Wipe everything?", body: "No undo." } },
        ],
      }),
      onAction: {
        finish: (ctx, state, args) => ({ state: { done: [...state.done, args.name] } }),
        open: (ctx, state, args) => ({ navigate: { view: "item", params: { name: args.name } } }),
        new: () => ({ navigate: { view: "new" } }),
        wipe: (ctx, state) => ({ state: { done: [] }, toast: { message: "wiped", tone: "ok" } }),
      },
    },
    { id: "item", title: (p) => "Item " + p.name, placement: "page", render: () => ({ type: "detail" }) },
    {
      id: "new", title: "New", placement: "page",
      render: () => ({ type: "form", fields: [{ kind: "text", id: "name", label: "Name", required: true }, { kind: "boolean", id: "urgent", label: "Urgent" }], submit: { id: "create", title: "Create" } }),
      onAction: { create: (ctx, state, args) => { globalThis.__created = args.values; return { back: true }; } },
    },
  ],
};
`;

/** Polls a condition that doesn't show up as a frame change. */
async function until(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for a condition.");
    await Bun.sleep(10);
  }
}

let root: string;
let host: PluginHost;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lewdev-tui-plugin-"));
  const dir = join(root, "plugin");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "lewdev-plugin.json"),
    JSON.stringify({ id: "demo", name: "Demo", version: "1.0.0", apiVersion: 0, main: "index.js" }),
  );
  await writeFile(join(dir, "index.js"), PLUGIN);
  host = new PluginHost({
    version: "0.4.0",
    api: null,
    profile: null,
    env: { XDG_CONFIG_HOME: root },
    extraPluginDirs: [dir],
  });
  await host.load();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function mount(
  viewId: string,
  events: { navigated: NavigateOutcome[]; toasts: string[]; back: number },
) {
  const setup = await createTestRenderer({ width: 100, height: 30 });
  const reactRoot = createRoot(setup.renderer);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  act(() => {
    reactRoot.render(
      <PluginViewScreen
        host={host}
        pluginId="demo"
        viewId={viewId}
        params={{ sandboxId: "sbx_1" }}
        onBack={() => {
          events.back += 1;
        }}
        onNavigate={(target) => events.navigated.push(target)}
        onTerminal={() => {}}
        onHome={() => {}}
        onOpenSandbox={() => {}}
        onSwitchProfile={() => {}}
        onToast={(_kind, message) => events.toasts.push(message)}
        onQuit={() => {}}
        onHints={() => {}}
      />,
    );
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  return {
    setup,
    async cleanup() {
      reactRoot.unmount();
      await setup.dispose();
    },
  };
}

test("renders a list, runs shortcuts and navigates", async () => {
  const events = { navigated: [] as NavigateOutcome[], toasts: [] as string[], back: 0 };
  const { setup, cleanup } = await mount("items", events);
  try {
    await setup.waitForFrame((frame) => frame.includes("alpha") && frame.includes("beta"));
    setup.mockInput.pressKey("f");
    await setup.waitForFrame((frame) => frame.includes("done"));
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    await until(() => events.navigated.length > 0);
    expect(events.navigated[0]?.title).toBe("Item beta");
    setup.mockInput.pressKey("w");
    await setup.waitForFrame((frame) => frame.includes("Wipe everything?"));
    setup.mockInput.pressEnter();
    await until(() => events.toasts.includes("wiped"));
    setup.mockInput.pressEscape();
    await until(() => events.back === 1);
  } finally {
    await cleanup();
  }
});

test("forms collect values and enforce required fields", async () => {
  const events = { navigated: [] as NavigateOutcome[], toasts: [] as string[], back: 0 };
  const { setup, cleanup } = await mount("new", events);
  try {
    await setup.waitForFrame((frame) => frame.includes("Name") && frame.includes("Create"));
    // Submit with the name empty.
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    await until(() => events.toasts.some((t) => t.includes("Fill in Name")));
    // Fill it in, tick urgent, submit.
    setup.mockInput.pressArrow("up");
    setup.mockInput.pressArrow("up");
    setup.mockInput.pressEnter();
    await setup.mockInput.typeText("Ship it");
    setup.mockInput.pressEnter();
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("[x] yes"));
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    await until(() => events.back === 1);
    expect((globalThis as { __created?: unknown }).__created).toEqual({
      name: "Ship it",
      urgent: true,
    });
  } finally {
    await cleanup();
  }
});
