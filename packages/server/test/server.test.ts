import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type LewdevApi, saveConfig } from "@lewdev/core";
import { PluginHost } from "@lewdev/host";

import { type RunningServer, serve } from "../src/index.js";

const PLUGIN = `
export default {
  views: [{
    id: "count", title: "Count", placement: "home-tab", initialState: { n: 0 },
    render: (ctx, state) => ({ type: "list", items: [{ id: "n", title: "n=" + state.n }],
      actions: [{ id: "inc", title: "Add" }, { id: "wipe", title: "Wipe", style: "destructive", confirm: { title: "Wipe?", body: "" } }] }),
    onAction: { inc: (ctx, s) => ({ state: { n: s.n + 1 } }), wipe: () => ({ state: { n: 0 } }) },
  }],
  actions: [{ id: "hi", title: "Hi", scope: "sandbox", run: async (ctx, args, params) => ({ toast: { message: "hi " + params.sandboxId } }) }],
};
`;

let root = "";
let server: RunningServer;
let host: PluginHost;
const created: unknown[] = [];

const fakeApi = {
  listSandboxes: async () => [{ id: "sbx_1", name: "web", status: "started" }],
  getSandbox: async (id: string) => ({ id, name: "web", status: "started" }),
  startSandbox: async () => ({}),
  stopSandbox: async () => ({}),
  restartSandbox: async () => ({}),
  listSessions: async () => [],
  createSession: async (_id: string, options: unknown) => {
    created.push(options);
    return { id: "ses_1" };
  },
  attachSession: (
    _id: string,
    _session: string,
    options: { onStdout?: (chunk: Uint8Array) => void },
  ) => {
    let finish: (info: { code: number }) => void = () => {};
    const done = new Promise<{ code: number }>((resolve) => {
      finish = resolve;
    });
    return {
      write: (data: string) => options.onStdout?.(new TextEncoder().encode(`echo:${data}`)),
      resize: () => {},
      signal: () => {},
      close: () => finish({ code: 0 }),
      done,
    };
  },
} as unknown as LewdevApi;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lewdev-serve-"));
  const dir = join(root, "plugin");
  await mkdir(dir);
  await writeFile(
    join(dir, "lewdev-plugin.json"),
    JSON.stringify({
      id: "counter",
      name: "Counter",
      version: "1.0.0",
      apiVersion: 0,
      main: "index.js",
    }),
  );
  await writeFile(join(dir, "index.js"), PLUGIN);
  host = new PluginHost({
    version: "dev",
    api: null,
    profile: null,
    env: { XDG_CONFIG_HOME: root },
    extraPluginDirs: [dir],
  });
  await host.load();
  server = await serve({
    host,
    api: fakeApi,
    version: "dev",
    profile: { name: "default", apiUrl: "https://aerolvm.test" },
    assets: { js: "console.log('app')", css: "body{}" },
    port: 0,
    token: "test-token",
  });
});

afterEach(async () => {
  await server.stop();
  await host.dispose();
  await rm(root, { recursive: true, force: true });
});

async function login(): Promise<string> {
  const response = await fetch(`${server.url}/?token=test-token`, { redirect: "manual" });
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("/");
  const cookie = response.headers.get("set-cookie") ?? "";
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
  expect(cookie).not.toContain("test-token");
  return cookie.split(";")[0] ?? "";
}

test("the token becomes a cookie; nothing is served without it", async () => {
  expect((await fetch(`${server.url}/`)).status).toBe(401);
  expect((await fetch(`${server.url}/assets/app.js`)).status).toBe(401);
  expect((await fetch(`${server.url}/?token=wrong`, { redirect: "manual" })).status).toBe(401);
  const cookie = await login();
  const page = await fetch(`${server.url}/`, { headers: { cookie } });
  expect(page.status).toBe(200);
  expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
  expect(page.headers.get("x-frame-options")).toBe("DENY");
  expect(
    await (await fetch(`${server.url}/assets/app.js`, { headers: { cookie } })).text(),
  ).toContain("app");
  expect((await fetch(`${server.url}/`, { headers: { cookie: `${cookie}x` } })).status).toBe(401);
});

test("foreign hosts and origins are refused", async () => {
  const cookie = await login();
  const rebound = await fetch(`${server.url}/`, { headers: { cookie, host: "evil.example:80" } });
  expect(rebound.status).toBe(421);
  const crossSite = await fetch(`${server.url}/`, {
    headers: { cookie, origin: "https://evil.example" },
  });
  expect(crossSite.status).toBe(403);
  const post = await fetch(`${server.url}/`, { method: "POST", headers: { cookie } });
  expect(post.status).toBe(405);
});

function connect(cookie: string) {
  const ws = new WebSocket(`${server.url.replace("http", "ws")}/ws`, {
    headers: { cookie, origin: server.url },
  } as unknown as string[]);
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const pending = new Map<
    number,
    (message: { result?: unknown; error?: { message: string } }) => void
  >();
  let next = 1;
  ws.onmessage = (message) => {
    const data = JSON.parse(String(message.data));
    if (data.event) events.push(data);
    else pending.get(data.id)?.(data);
  };
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("socket error"));
  });
  return {
    ws,
    events,
    opened,
    call(method: string, params: Record<string, unknown> = {}) {
      const id = next++;
      ws.send(JSON.stringify({ id, method, params }));
      // biome-ignore lint/suspicious/noExplicitAny: results vary by method; tests read fields directly
      return new Promise<{ result?: any; error?: { message: string } }>((resolve) =>
        pending.set(id, resolve),
      );
    },
  };
}

async function until(condition: () => boolean): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > 2000) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

test("websocket RPC: hello, views, confirmations, actions and terminals", async () => {
  const cookie = await login();
  const client = connect(cookie);
  await client.opened;

  const hello = await client.call("hello");
  expect(hello.result.homeTabs.map((t: { viewId: string }) => t.viewId)).toContain("count");
  expect(
    hello.result.sandboxActions.find((a: { pluginId: string }) => a.pluginId === "counter"),
  ).toMatchObject({ pluginId: "counter", id: "hi" });

  const opened = await client.call("view.open", {
    pluginId: "counter",
    viewId: "count",
    params: {},
  });
  const handle = opened.result.handle;
  expect(opened.result.snapshot.tree.items[0].title).toBe("n=0");
  await client.call("view.action", { handle, actionId: "inc" });
  await until(() =>
    client.events.some(
      (e) => e.event === "view.snapshot" && JSON.stringify(e.data).includes("n=1"),
    ),
  );
  const unconfirmed = await client.call("view.action", { handle, actionId: "wipe" });
  expect(unconfirmed.error?.message).toContain("confirming");
  expect(
    (await client.call("view.action", { handle, actionId: "wipe", confirmed: true })).error,
  ).toBeUndefined();
  expect(
    (await client.call("view.action", { handle, actionId: "not-in-tree" })).result.error,
  ).toContain("isn't available");

  const ran = await client.call("action.run", {
    pluginId: "counter",
    actionId: "hi",
    sandboxId: "sbx_1",
  });
  expect(ran.result.toast.message).toBe("hi sbx_1");

  const terminal = await client.call("terminal.open", { sandboxId: "sbx_1", cols: 90, rows: 20 });
  expect(terminal.result.sessionId).toBe("ses_1");
  expect(created[0]).toMatchObject({ name: "lewdev", pty: true, cols: 90, rows: 20 });
  await client.call("terminal.input", { tid: terminal.result.tid, data: "ls\r" });
  await until(() => client.events.some((e) => e.event === "terminal.data"));
  const data = client.events.find((e) => e.event === "terminal.data")?.data.data as string;
  expect(Buffer.from(data, "base64").toString()).toBe("echo:ls\r");
  await client.call("terminal.close", { tid: terminal.result.tid });

  expect((await client.call("nope")).error?.message).toContain("Unknown method");
  client.ws.close();
});

test("the websocket refuses missing cookies and foreign origins", async () => {
  const cookie = await login();
  const noCookie = await fetch(`${server.url}/ws`, {
    headers: { upgrade: "websocket", origin: server.url },
  });
  expect(noCookie.status).toBe(401);
  const foreign = await fetch(`${server.url}/ws`, {
    headers: { cookie, upgrade: "websocket", origin: "https://evil.example" },
  });
  expect(foreign.status).toBe(403);
});

test("serve refuses non-loopback addresses", async () => {
  await expect(
    serve({
      host,
      api: null,
      version: "dev",
      profile: null,
      assets: { js: "", css: "" },
      hostname: "0.0.0.0",
      port: 0,
    }),
  ).rejects.toThrow("only listens on this machine");
});

test("hello lists profiles, and profile.switch serves the new one after a reconnect", async () => {
  await server.stop();
  await saveConfig(
    { apiUrl: "https://a.test", apiToken: "tok-a" },
    { XDG_CONFIG_HOME: root },
    {
      profile: "a",
    },
  );
  await saveConfig(
    { apiUrl: "https://b.test", apiToken: "tok-b" },
    { XDG_CONFIG_HOME: root },
    {
      profile: "b",
      activate: false,
    },
  );
  const switched: string[] = [];
  let next: PluginHost | null = null;
  server = await serve({
    host,
    api: fakeApi,
    version: "dev",
    profile: { name: "a", apiUrl: "https://a.test" },
    assets: { js: "", css: "" },
    port: 0,
    token: "test-token",
    switchProfile: async (name) => {
      switched.push(name);
      next = new PluginHost({
        version: "dev",
        api: null,
        profile: { name, apiUrl: "https://b.test" },
        env: { XDG_CONFIG_HOME: root },
      });
      await next.load();
      return { host: next, api: fakeApi, profile: { name, apiUrl: "https://b.test" } };
    },
  });
  const cookie = await login();
  const first = connect(cookie);
  await first.opened;
  const hello = (await first.call("hello")).result;
  expect(hello.profiles).toEqual([
    { name: "a", apiUrl: "https://a.test" },
    { name: "b", apiUrl: "https://b.test" },
  ]);
  expect(hello.profilesLocked).toBeNull();
  expect(JSON.stringify(hello)).not.toContain("tok-");

  const closed = new Promise<number>((resolve) => {
    first.ws.onclose = (event) => resolve(event.code);
  });
  expect((await first.call("profile.switch", { name: "b" })).result).toEqual({ ok: true });
  expect(await closed).toBe(1012);
  expect(switched).toEqual(["b"]);

  const second = connect(cookie);
  await second.opened;
  expect((await second.call("hello")).result.profile.name).toBe("b");
  expect(server.host).toBe(next as unknown as PluginHost);
  second.ws.close();
  // The server disposes the old host itself; afterEach disposes the new one.
  host = server.host;
});
