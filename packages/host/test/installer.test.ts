import { afterEach, beforeEach, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

import {
  extractPlugin,
  Installer,
  indexMessage,
  PluginHost,
  packPlugin,
  parseSpec,
  pluginReleaseMessage,
  Registry,
  readLock,
  sha256,
  tar,
} from "../src/index.js";
import { tempConfig } from "./helpers.js";

const official = generateKeyPairSync("ed25519");
const thirdParty = generateKeyPairSync("ed25519");
const OFFICIAL_PEM = official.publicKey.export({ type: "spki", format: "pem" }).toString();
const THIRD_PARTY_B64 = thirdParty.publicKey
  .export({ type: "spki", format: "der" })
  .toString("base64");
const BASE = "https://github.com/harlew-dev/lewdev/releases/download/plugins/";

let config: Awaited<ReturnType<typeof tempConfig>>;
let files: Map<string, Uint8Array>;
let requests: string[];

beforeEach(async () => {
  config = await tempConfig();
  files = new Map();
  requests = [];
});
afterEach(async () => {
  await config.cleanup();
});

async function buildArchive(
  manifest: Record<string, unknown>,
  code = "export default {};",
): Promise<Uint8Array> {
  const dir = join(config.root, `src-${manifest.id}-${manifest.version}`);
  await mkdir(join(dir, "dist"), { recursive: true });
  await writeFile(
    join(dir, "lewdev-plugin.json"),
    JSON.stringify({
      apiVersion: 0,
      main: "dist/plugin.js",
      name: String(manifest.id),
      ...manifest,
    }),
  );
  await writeFile(join(dir, "dist", "plugin.js"), code);
  const out = join(config.root, `${manifest.id}-${manifest.version}.tgz`);
  await packPlugin(dir, out);
  return new Uint8Array(await readFile(out));
}

async function publishOfficial(
  plugins: { manifest: Record<string, unknown>; tamper?: boolean }[],
  generatedAt = "2026-12-01T00:00:00.000Z",
) {
  const entries = [];
  for (const { manifest, tamper } of plugins) {
    const data = await buildArchive(manifest);
    const file = `${manifest.id}-${manifest.version}.tgz`;
    files.set(BASE + file, tamper ? new Uint8Array([...data, 0]) : data);
    entries.push({
      id: manifest.id,
      name: manifest.id,
      description: "",
      version: manifest.version,
      file,
      sha256: sha256(data),
      apiVersion: 0,
    });
  }
  const body = new TextEncoder().encode(JSON.stringify({ generatedAt, plugins: entries }));
  files.set(`${BASE}index.json`, body);
  files.set(
    `${BASE}index.json.sig`,
    new Uint8Array(sign(null, indexMessage(body), official.privateKey)),
  );
}

async function publishGithub(
  repo: string,
  manifest: Record<string, unknown>,
  signWith?: typeof thirdParty,
) {
  const data = await buildArchive(manifest);
  const tag = `v${manifest.version}`;
  const prefix = `https://github.com/${repo}/releases/download/${tag}/`;
  const file = `${manifest.id}-${manifest.version}.tgz`;
  const sums = new TextEncoder().encode(`${sha256(data)}  ${file}\n`);
  files.set(prefix + file, data);
  files.set(`${prefix}SHA256SUMS`, sums);
  const assets = [
    { name: file, browser_download_url: prefix + file },
    { name: "SHA256SUMS", browser_download_url: `${prefix}SHA256SUMS` },
  ];
  if (signWith) {
    const sig = sign(
      null,
      pluginReleaseMessage(String(manifest.id), String(manifest.version), sums),
      signWith.privateKey,
    );
    files.set(`${prefix}SHA256SUMS.sig`, new Uint8Array(sig));
    assets.push({ name: "SHA256SUMS.sig", browser_download_url: `${prefix}SHA256SUMS.sig` });
  }
  files.set(
    `https://api.github.com/repos/${repo}/releases/latest`,
    new TextEncoder().encode(JSON.stringify({ tag_name: tag, assets })),
  );
}

function installer(): Installer {
  const registry = new Registry({
    indexPublicKeyPem: OFFICIAL_PEM,
    fetch: async (url) => {
      requests.push(url);
      const body = files.get(url);
      return body ? new Response(body) : new Response("missing", { status: 404 });
    },
  });
  return new Installer({ version: "0.4.0", env: config.env, registry, cwd: config.root });
}

test("parseSpec understands names, repos and paths", () => {
  expect(parseSpec("tasks")).toEqual({ kind: "official", id: "tasks" });
  expect(parseSpec("gh:me/lewdev-x")).toEqual({ kind: "github", repo: "me/lewdev-x", id: null });
  expect(parseSpec("https://github.com/me/x.git")).toEqual({
    kind: "github",
    repo: "me/x",
    id: null,
  });
  expect(parseSpec("me/x#thing")).toEqual({ kind: "github", repo: "me/x", id: "thing" });
  expect(parseSpec("./p", "/work")).toEqual({ kind: "link", path: resolve("/work", "p") });
  expect(parseSpec("/a/b.tgz")).toEqual({ kind: "file", path: resolve("/a/b.tgz") });
  expect(() => parseSpec("Not A Plugin!")).toThrow();
});

test("official installs verify the index and checksums, pull in requirements, and load", async () => {
  await publishOfficial([
    { manifest: { id: "agent-auth", version: "1.0.0" } },
    { manifest: { id: "agents", version: "1.0.0", requires: { "agent-auth": ">=1.0.0" } } },
  ]);
  const message = await installer().install("agents");
  expect(message).toContain("Installed agent-auth 1.0.0");
  expect(message).toContain("Installed agents 1.0.0");
  const lock = await readLock(join(config.configDir, "plugins.lock.json"));
  expect(lock.plugins.agents?.source).toBe("official");
  expect(lock.plugins["agent-auth"]?.updates).toBe("auto");
  // Windows has no POSIX modes; lewdev scopes its config directory with ACLs there.
  if (process.platform !== "win32") {
    expect((await stat(join(config.configDir, "plugins", "agents", "1.0.0"))).mode & 0o777).toBe(
      0o700,
    );
  }

  const host = new PluginHost({ version: "0.4.0", api: null, profile: null, env: config.env });
  const infos = await host.load();
  expect(infos.filter((info) => info.id !== "lewdev").map((info) => [info.id, info.state])).toEqual(
    [
      ["agent-auth", "active"],
      ["agents", "active"],
    ],
  );
});

test("browsing before any official plugin is published says so", async () => {
  // `files` is empty: the plugins release and its index.json don't exist.
  await expect(installer().browse()).rejects.toThrow(
    "No official plugins have been published yet.",
  );
});

test("a bad index signature or checksum is refused and nothing is installed", async () => {
  await publishOfficial([{ manifest: { id: "tasks", version: "1.0.0" } }]);
  files.set(`${BASE}index.json.sig`, new Uint8Array(64));
  await expect(installer().install("tasks")).rejects.toThrow("signature");

  await publishOfficial([{ manifest: { id: "tasks", version: "1.0.0" }, tamper: true }]);
  await expect(installer().install("tasks")).rejects.toThrow("checksum");
  const lock = await readLock(join(config.configDir, "plugins.lock.json"));
  expect(lock.plugins).toEqual({});
  expect((await readdir(join(config.configDir, "plugins")).catch(() => [])).length).toBe(0);
});

test("updates stage, promote on the next start, prune, and roll back; old indexes are refused", async () => {
  await publishOfficial(
    [{ manifest: { id: "tasks", version: "1.0.0" } }],
    "2026-12-01T00:00:00.000Z",
  );
  await installer().install("tasks");
  await publishOfficial(
    [{ manifest: { id: "tasks", version: "1.1.0" } }],
    "2026-12-02T00:00:00.000Z",
  );

  const available = await installer().checkUpdates({ force: true });
  expect(available).toEqual([{ id: "tasks", current: "1.0.0", latest: "1.1.0" }]);
  let lock = await readLock(join(config.configDir, "plugins.lock.json"));
  expect(lock.plugins.tasks?.version).toBe("1.0.0");
  expect(lock.plugins.tasks?.staged?.version).toBe("1.1.0");

  expect(await installer().promoteStaged()).toEqual(["tasks 1.1.0"]);
  lock = await readLock(join(config.configDir, "plugins.lock.json"));
  expect(lock.plugins.tasks).toMatchObject({ version: "1.1.0", previous: "1.0.0" });

  await publishOfficial(
    [{ manifest: { id: "tasks", version: "1.2.0" } }],
    "2026-12-03T00:00:00.000Z",
  );
  await installer().update("tasks");
  await installer().promoteStaged();
  expect((await readdir(join(config.configDir, "plugins", "tasks"))).sort()).toEqual([
    "1.1.0",
    "1.2.0",
  ]);

  expect(await installer().rollback("tasks")).toContain("1.1.0");
  lock = await readLock(join(config.configDir, "plugins.lock.json"));
  expect(lock.plugins.tasks).toMatchObject({
    version: "1.1.0",
    previous: "1.2.0",
    updates: "notify",
  });

  // Replaying the first index after a newer one was seen is refused.
  await publishOfficial(
    [{ manifest: { id: "tasks", version: "9.0.0" } }],
    "2026-11-01T00:00:00.000Z",
  );
  expect(await installer().checkUpdates({ force: true })).toEqual([]);
});

test("third-party releases pin their key on first install and refuse a different one", async () => {
  await publishGithub(
    "someone/lewdev-x",
    { id: "xtool", version: "1.0.0", publicKey: THIRD_PARTY_B64 },
    thirdParty,
  );
  expect(await installer().install("someone/lewdev-x")).toContain("(signed)");
  const lock = await readLock(join(config.configDir, "plugins.lock.json"));
  expect(lock.plugins.xtool?.publicKey).toBe(THIRD_PARTY_B64);

  const impostor = generateKeyPairSync("ed25519");
  await publishGithub("someone/lewdev-x", { id: "xtool", version: "1.1.0" }, impostor);
  await expect(installer().update("xtool")).rejects.toThrow("pinned");
  await publishGithub("someone/lewdev-x", { id: "xtool", version: "1.1.0" });
  await expect(installer().update("xtool")).rejects.toThrow("unsigned");
});

test("link, remove with dependents, and remove with data", async () => {
  const dir = join(config.root, "linked");
  await mkdir(dir);
  await writeFile(
    join(dir, "lewdev-plugin.json"),
    JSON.stringify({ id: "base", name: "Base", version: "0.1.0", apiVersion: 0, main: "index.js" }),
  );
  await writeFile(join(dir, "index.js"), "export default {};");
  await installer().install(dir);
  await publishOfficial([{ manifest: { id: "child", version: "1.0.0", requires: { base: "*" } } }]);
  await installer().install("child");
  await expect(installer().remove("base", false)).rejects.toThrow("child");

  const dataDir = join(config.configDir, "plugin-data", "child", "default");
  await mkdir(dataDir, { recursive: true });
  expect(await installer().remove("child", true)).toContain("and its data");
  await expect(stat(join(config.configDir, "plugin-data", "child"))).rejects.toThrow();
  expect(await installer().remove("base", false)).toContain("Removed base");
  await stat(dir); // a linked folder is never deleted
});

test("archives that escape the plugin folder or hold links are refused", async () => {
  const evil = gzipSync(
    tar([
      {
        path: "lewdev-plugin.json",
        type: "file",
        mode: 0o644,
        data: new TextEncoder().encode("{}"),
      },
      { path: "../escape.txt", type: "file", mode: 0o644, data: new Uint8Array([1]) },
    ]),
  );
  await expect(extractPlugin(evil, join(config.root, "out"))).rejects.toThrow("leaves");
  const absolute = gzipSync(
    tar([{ path: "/etc/x", type: "file", mode: 0o644, data: new Uint8Array([1]) }]),
  );
  await expect(extractPlugin(absolute, join(config.root, "out2"))).rejects.toThrow("absolute");
  await expect(stat(join(config.root, "escape.txt"))).rejects.toThrow();
});
