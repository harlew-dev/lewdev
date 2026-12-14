import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CredentialsService } from "@lewdev/plugin-api";
import { createTestContext } from "@lewdev/plugin-api/testing";

import plugin from "../src/index.js";
import {
  dueForRefresh,
  mergeEnvFile,
  mergeJson,
  shellQuote,
  syncRecords,
  syncSandbox,
} from "../src/sync.js";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lewdev-agent-auth-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const PULLS: Record<string, unknown> = {
  codex: {
    profile_id: "p1",
    provider: "codex",
    method: "chatgpt",
    account: "sam@example.com",
    encryption: "none",
    files: [
      { path: "/root/.codex/auth.json", mode: "0600", value: '{"tokens":{"access_token":"a"}}' },
      { path: "/root/.codex/config.toml", mode: "0644", value: "model = 'x'\n", if_missing: true },
    ],
    env: [],
    refresh_by: "2026-12-13T10:00:00.000Z",
  },
  "claude-code": {
    profile_id: "p1",
    provider: "claude-code",
    method: "subscription",
    account: null,
    encryption: "none",
    files: [
      {
        path: "/root/.claude.json",
        mode: "0600",
        value: '{"hasCompletedOnboarding":true,"projects":{"/root":{"trusted":true}}}',
        merge: "json",
      },
    ],
    env: [{ name: "CLAUDE_CODE_OAUTH_TOKEN", value: "sk-ant-oat01-it's" }],
    refresh_by: null,
  },
};

function fakeServer(requests: { url: string; body: unknown; auth: string | null }[]) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url, body, auth: new Headers(init?.headers).get("authorization") });
    if (url.endsWith("/v1/pull")) {
      const provider = (body as { provider: string }).provider;
      const pulled = PULLS[provider];
      if (!pulled) {
        return Response.json({ error: { code: "not_found", message: "none" } }, { status: 404 });
      }
      return Response.json(pulled);
    }
    if (url.endsWith("/v1/providers")) return Response.json({ data: [{ id: "codex" }] });
    return new Response("nope", { status: 404 });
  };
}

function context(requests: { url: string; body: unknown; auth: string | null }[] = []) {
  return createTestContext({
    pluginId: "agent-auth",
    settings: { url: "https://auth.test/", agents: "claude-code,codex,opencode" },
    secrets: { token: "aap_secret" },
    storageDir: dir,
    fetch: fakeServer(requests),
  });
}

test("shell quoting and env merging", () => {
  expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  expect(mergeEnvFile("export A='1'\n# keep\nexport B='2'\n", { B: "3", C: "4" })).toBe(
    "export A='1'\n# keep\nexport B='3'\nexport C='4'\n",
  );
  expect(mergeJson({ a: { b: 1, c: [1] }, d: 1 }, { a: { c: [2] }, e: 2 })).toEqual({
    a: { b: 1, c: [2] },
    d: 1,
    e: 2,
  });
});

test("sync writes files, merges JSON, respects if_missing and records refresh times", async () => {
  const requests: { url: string; body: unknown; auth: string | null }[] = [];
  const t = context(requests);
  const sandbox = t.sandboxState("sbx_1");
  sandbox.files.set("/root/.codex/config.toml", { content: "custom\n" });
  sandbox.files.set("/root/.claude.json", { content: '{"userID":"u","projects":{"/x":{}}}' });

  const result = await syncSandbox(t.ctx, "sbx_1", ["claude-code", "codex", "opencode"]);
  expect(result.synced).toEqual(["claude-code", "codex"]);
  expect(result.skipped[0]?.agent).toBe("opencode");
  expect(result.skipped[0]?.reason).toContain("no login stored");

  expect(requests[0]?.url).toBe("https://auth.test/v1/pull");
  expect(requests[0]?.auth).toBe("Bearer aap_secret");
  expect(requests[0]?.body).toEqual({ provider: "claude-code", home: "/root" });

  expect(sandbox.files.get("/root/.codex/auth.json")).toEqual({
    content: '{"tokens":{"access_token":"a"}}',
    mode: 0o600,
  });
  expect(sandbox.files.get("/root/.codex/config.toml")?.content).toBe("custom\n");
  expect(JSON.parse(sandbox.files.get("/root/.claude.json")?.content ?? "")).toEqual({
    userID: "u",
    hasCompletedOnboarding: true,
    projects: { "/x": {}, "/root": { trusted: true } },
  });
  expect(sandbox.files.get("/run/lewdev/env")).toEqual({
    content: `export CLAUDE_CODE_OAUTH_TOKEN='sk-ant-oat01-it'\\''s'\n`,
    mode: 0o600,
  });
  expect(sandbox.files.get("/etc/profile.d/lewdev.sh")?.content).toContain(". /run/lewdev/env");

  const records = await syncRecords(t.ctx);
  expect(records.sbx_1?.agents.codex?.refreshBy).toBe("2026-12-13T10:00:00.000Z");
  // Windows has no POSIX modes to check.
  if (process.platform !== "win32") {
    expect((await stat(join(dir, "synced.json"))).mode & 0o777).toBe(0o600);
  }
  expect(dueForRefresh(records, Date.parse("2026-12-13T09:50:00.000Z"), 15 * 60_000)).toEqual([
    { sandboxId: "sbx_1", agent: "codex" },
  ]);
  expect(t.emitted.some((event) => event.name === "agent-auth.synced")).toBe(true);
});

test("the credentials service and the sandbox.created hook", async () => {
  const t = context();
  const service = plugin.services?.credentials?.(t.ctx) as CredentialsService;
  expect(await service.configured()).toBe(true);
  const pulled = await service.pull("claude-code");
  expect(pulled.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-it's" });
  expect(pulled.files[0]?.merge).toBe(true);

  await plugin.hooks?.["sandbox.created"]?.(t.ctx, { sandboxId: "sbx_2" });
  expect(t.sandboxState("sbx_2").files.has("/root/.codex/auth.json")).toBe(true);
  expect(t.toasts[0]?.message).toContain("Wrote logins");

  await t.ctx.settings.set({ autoSync: false });
  await plugin.hooks?.["sandbox.created"]?.(t.ctx, { sandboxId: "sbx_3" });
  expect(t.sandboxes.get("sbx_3")?.files.size ?? 0).toBe(0);
});

test("an unconfigured plugin explains itself and skips hooks", async () => {
  const t = createTestContext({ pluginId: "agent-auth", storageDir: dir });
  const service = plugin.services?.credentials?.(t.ctx) as CredentialsService;
  expect(await service.configured()).toBe(false);
  await plugin.hooks?.["sandbox.created"]?.(t.ctx, { sandboxId: "sbx_1" });
  const logins = plugin.views?.[0] as unknown as {
    render(ctx: unknown, state: null, params: Record<string, string>): Promise<{ type: string }>;
  };
  const tree = await logins.render(t.ctx, null, { sandboxId: "sbx_1" });
  expect(tree?.type).toBe("message");
  expect(JSON.stringify(tree)).not.toContain("aap_");
});

test("sealed logins are refused rather than written as ciphertext", async () => {
  const t = createTestContext({
    pluginId: "agent-auth",
    settings: { url: "https://auth.test" },
    secrets: { token: "aap_secret" },
    storageDir: dir,
    fetch: async () => Response.json({ ...(PULLS.codex as object), encryption: "sealed_box" }),
  });
  const result = await syncSandbox(t.ctx, "sbx_1", ["codex"]);
  expect(result.synced).toEqual([]);
  expect(result.skipped[0]?.reason).toContain("seals");
  expect(t.sandboxState("sbx_1").files.size).toBe(0);
});
