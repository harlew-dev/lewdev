import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { stat } from "node:fs/promises";
import { join } from "node:path";

import { PluginHost } from "../src/host.js";
import { ViewSession } from "../src/view-session.js";
import { fakeApi, installFixtures, type TempConfig, tempConfig } from "./helpers.js";

const GOOD = {
  manifest: {
    id: "good",
    name: "Good",
    permissions: ["sandbox.exec", "storage"],
    provides: ["greeter"],
  },
  source: `
export default {
  settings: { url: { type: "url", label: "URL" }, token: { type: "secret", label: "Token" }, on: { type: "boolean", label: "On", default: true } },
  views: [
    {
      id: "tab", title: "Good tab", placement: "sandbox-tab", order: 20, initialState: { count: 0 },
      render: (ctx, state, params) => ({ type: "list", items: [{ id: "a", title: "count " + state.count + " in " + params.sandboxId, actions: [{ id: "inc", title: "Increment", args: { by: 2 } }] }], actions: [{ id: "open", title: "Open page" }, { id: "boom", title: "Boom" }, { id: "wipe", title: "Wipe", style: "destructive" }] }),
      onAction: {
        inc: (ctx, state, args) => ({ state: { count: state.count + args.by } }),
        open: () => ({ navigate: { view: "page", params: { item: "a" } } }),
        boom: () => { throw new Error("kaboom"); },
        wipe: () => { globalThis.__wiped = true; },
      },
    },
    { id: "page", title: (p) => "Item " + p.item, placement: "page", render: () => ({ type: "detail", fields: [{ label: "x", value: "y" }] }) },
    { id: "broken", title: "Broken", placement: "home-tab", render: () => { throw new Error("render failed"); } },
  ],
  actions: [{ id: "hello", title: "Hello", scope: "sandbox", run: async (ctx, args, params) => {
    const r = await ctx.sandbox(params.sandboxId).exec("echo hi");
    return { toast: { message: r.stdout } };
  } }],
  commands: [{ name: "greet", summary: "Say hi", run: async (ctx, argv, io) => { io.stdout("hi " + argv.join(" ") + "\\n"); return 0; } }],
  hooks: { "sandbox.created": () => ({ env: { A: "1" } }) },
  services: { greeter: () => ({ greet: (n) => "hello " + n }) },
};
`,
};

const NEEDS_GOOD = {
  manifest: { id: "needer", name: "Needer", requires: { good: "^1.0.0" } },
  source: `export default { activate(ctx) { globalThis.__neederSaw = ctx.services.get("greeter").greet("x"); } };`,
};

let config: TempConfig;

beforeEach(async () => {
  config = await tempConfig();
});

afterEach(async () => {
  await config.cleanup();
});

function makeHost(extra: Partial<ConstructorParameters<typeof PluginHost>[0]> = {}) {
  const fake = fakeApi();
  const host = new PluginHost({
    version: "0.4.0",
    api: fake.api,
    profile: { name: "default", apiUrl: "http://127.0.0.1:8080" },
    env: config.env,
    hookTimeoutMs: 200,
    ...extra,
  });
  return { host, ...fake };
}

describe("loading", () => {
  test("loads plugins, requirements first, and exposes their contributions", async () => {
    await installFixtures(config, [NEEDS_GOOD, GOOD]);
    const { host } = makeHost();
    const infos = (await host.load()).filter((info) => info.id !== "lewdev");
    expect(infos.map((info) => [info.id, info.state])).toEqual([
      ["good", "active"],
      ["needer", "active"],
    ]);
    expect((globalThis as { __neederSaw?: string }).__neederSaw).toBe("hello x");
    expect(host.sandboxTabs().map((tab) => tab.viewId)).toEqual(["tab"]);
    expect(host.homeTabs().map((tab) => `${tab.pluginId}:${tab.viewId}`)).toEqual([
      "lewdev:snapshots",
      "good:broken",
      "lewdev:plugins",
    ]);
    expect(host.sandboxActions().map((action) => action.contribution.id)).toEqual([
      "create-snapshot",
      "hello",
    ]);
    expect(host.viewTitle({ pluginId: "good", viewId: "page" }, { item: "7" })).toBe("Item 7");
  });

  test("a plugin that fails to load doesn't stop the others", async () => {
    await installFixtures(
      config,
      [
        GOOD,
        { manifest: { id: "bad", name: "Bad" }, source: "throw new Error('nope at import');" },
        { manifest: { id: "future", name: "Future", apiVersion: 9 }, source: "export default {};" },
        {
          manifest: { id: "lonely", name: "Lonely", requires: { missing: "^1" } },
          source: "export default {};",
        },
        {
          manifest: { id: "old", name: "Old", requires: { good: "^2" } },
          source: "export default {};",
        },
        { manifest: { id: "off", name: "Off" }, source: "export default {};" },
      ],
      { disabled: ["off"] },
    );
    const { host } = makeHost();
    const infos = Object.fromEntries((await host.load()).map((info) => [info.id, info]));
    expect(infos.good?.state).toBe("active");
    expect(infos.bad?.state).toBe("failed");
    expect(infos.bad?.reason).toContain("nope at import");
    expect(infos.future?.reason).toContain("newer lewdev");
    expect(infos.lonely?.reason).toContain("requires missing");
    expect(infos.old?.reason).toContain("1.0.0 is installed");
    expect(infos.off?.state).toBe("disabled");
  });

  test("engines.lewdev is checked", async () => {
    await installFixtures(config, [
      {
        manifest: { id: "picky", name: "Picky", engines: { lewdev: ">=9.0.0" } },
        source: "export default {};",
      },
    ]);
    const { host } = makeHost();
    const [info] = (await host.load()).filter((entry) => entry.id !== "lewdev");
    expect(info?.state).toBe("failed");
    expect(info?.reason).toContain("needs lewdev >=9.0.0");
  });

  test("a destructive action without a confirmation is refused", async () => {
    await installFixtures(config, [
      {
        manifest: { id: "rude", name: "Rude" },
        source: `export default { actions: [{ id: "wipe", title: "Wipe", scope: "global", style: "destructive", run: async () => {} }] };`,
      },
    ]);
    const { host } = makeHost();
    const [info] = (await host.load()).filter((entry) => entry.id !== "lewdev");
    expect(info?.reason).toContain("no confirmation");
  });
});

describe("context", () => {
  test("settings and secrets are stored per profile with mode 0600 and kept apart", async () => {
    await installFixtures(config, [GOOD]);
    const { host } = makeHost();
    await host.load();
    expect(await host.getSettings("good")).toEqual({ on: true });
    await host.setSettings("good", { url: "https://auth.example" });
    await host.setSecret("good", "token", "s3cret");
    expect(await host.getSettings("good")).toEqual({ url: "https://auth.example", on: true });
    expect(await host.getSecret("good", "token")).toBe("s3cret");
    expect(await host.secretStatus("good")).toEqual({ token: true });
    await expect(host.setSettings("good", { token: "x" })).rejects.toThrow("secret");
    if (process.platform !== "win32") {
      const mode =
        (await stat(join(config.configDir, "secrets", "default", "good.json"))).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  test("permissions are enforced and fetch is limited to allowed origins", async () => {
    await installFixtures(config, [GOOD]);
    const { host, calls } = makeHost();
    await host.load();
    const ctx = host.plugin("good")?.ctx;
    if (!ctx) throw new Error("not loaded");
    await ctx.sandbox("sbx_1").exec("ls");
    expect(calls.exec).toEqual([{ id: "sbx_1", command: "ls" }]);
    await expect(ctx.sandbox("sbx_1").files.read("/x")).rejects.toThrow("sandbox.files");
    await expect(ctx.fetch("https://evil.example/")).rejects.toThrow("may not reach");
    expect(ctx.storage.dir).toBe(join(config.configDir, "plugin-data", "good", "default"));
  });

  test("hooks collect results; a slow hook becomes a toast", async () => {
    await installFixtures(config, [
      GOOD,
      {
        manifest: { id: "slow", name: "Slow" },
        source: `export default { hooks: { "sandbox.created": () => new Promise(() => {}) } };`,
      },
    ]);
    const { host } = makeHost();
    const toasts: string[] = [];
    host.addUi({ toast: (toast) => toasts.push(toast.message) });
    await host.load();
    const results = await host.runHook("sandbox.created", { sandboxId: "sbx_1" });
    expect(results).toEqual([{ pluginId: "good", result: { env: { A: "1" } } }]);
    expect(toasts[0]).toContain("Slow");
  });

  test("commands run with their arguments", async () => {
    await installFixtures(config, [GOOD]);
    const { host } = makeHost();
    await host.load();
    let out = "";
    const code = await host.runCommand("good", ["greet", "there"], {
      stdout: (text) => {
        out += text;
      },
      stderr: () => {},
    });
    expect(code).toBe(0);
    expect(out).toBe("hi there\n");
    let err = "";
    expect(
      await host.runCommand("nope", [], {
        stdout: () => {},
        stderr: (t) => {
          err += t;
        },
      }),
    ).toBe(1);
    expect(err).toContain("no plugin");
  });
});

describe("views", () => {
  async function open() {
    await installFixtures(config, [GOOD]);
    const made = makeHost();
    await made.host.load();
    const session = new ViewSession(
      made.host,
      { pluginId: "good", viewId: "tab" },
      { sandboxId: "sbx_1" },
    );
    await session.render();
    return { ...made, session };
  }

  test("renders, runs actions with state, and navigates", async () => {
    const { session } = await open();
    const first = session.snapshot.tree;
    expect(first?.type === "list" && first.items?.[0]?.title).toBe("count 0 in sbx_1");
    await session.action("inc", { by: 2 });
    await session.render();
    const second = session.snapshot.tree;
    expect(second?.type === "list" && second.items?.[0]?.title).toBe("count 2 in sbx_1");
    const outcome = await session.action("open", undefined);
    expect(outcome.navigate).toEqual({
      pluginId: "good",
      viewId: "page",
      params: { sandboxId: "sbx_1", item: "a" },
      title: "Item a",
    });
    session.close();
  });

  test("only actions in the current tree run, with the tree's args", async () => {
    const { session } = await open();
    expect((await session.action("not-there", undefined)).error).toContain("isn't available");
    // A client can't change args the plugin rendered; `by` stays 2.
    await session.action("inc", { by: 1000 });
    await session.render();
    const tree = session.snapshot.tree;
    expect(tree?.type === "list" && tree.items?.[0]?.title).toBe("count 2 in sbx_1");
    session.close();
  });

  test("errors in actions and renders are shown, not thrown", async () => {
    const { session, host } = await open();
    expect((await session.action("boom", undefined)).error).toBe("kaboom");
    // A destructive action the plugin gave no confirmation never runs.
    expect((await session.action("wipe", undefined)).error).toContain("no confirmation");
    expect((globalThis as { __wiped?: boolean }).__wiped).toBeUndefined();
    const broken = new ViewSession(host, { pluginId: "good", viewId: "broken" }, {});
    await broken.render();
    const tree = broken.snapshot.tree;
    expect(tree?.type).toBe("message");
    expect(tree?.type === "message" && tree.body).toBe("render failed");
    session.close();
    broken.close();
  });

  test("plugin-level actions run from the sandbox page", async () => {
    const { host } = await open();
    const { runPluginAction } = await import("../src/view-session.js");
    const outcome = await runPluginAction(host, "good", "hello", { sandboxId: "sbx_1" });
    expect(outcome.toast?.message).toBe("ran echo hi");
  });
});
