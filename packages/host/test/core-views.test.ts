import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  type CreateSandboxInput,
  getKeyPath,
  listProfiles,
  loadConfig,
  type RegisterSnapshotInput,
  type RuntimeAvailabilityReport,
  type SnapshotInfo,
  saveConfig,
} from "@lewdev/core";
import { type FormField, fieldVisible, type FormView, visibleFields } from "@lewdev/plugin-api";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { CoreApi } from "../src/core-views/api.js";
import {
  createSizeInput,
  expandHomePath,
  moveSize,
  readDockerfileContents,
  resolveDockerfilePath,
  SIZE_PRESETS,
} from "../src/core-views/create-form.js";
import { newSandboxFields, newSandboxInput } from "../src/core-views/new-sandbox.js";
import { newProfileInput, profileOverride } from "../src/core-views/profiles.js";
import {
  createSnapshotNeedsConfirmation,
  newSnapshotSizeInput,
} from "../src/core-views/snapshot-form.js";
import { sortSnapshots } from "../src/core-views/snapshots.js";
import { PluginHost } from "../src/host.js";
import { ViewSession, type ViewSnapshot } from "../src/view-session.js";
import { fakeApi, type TempConfig, tempConfig } from "./helpers.js";

/** Resolves once the view publishes a snapshot that passes `ready`. */
function until(session: ViewSession, ready: (snapshot: ViewSnapshot) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The view never got there.")), 2000);
    let unsubscribe: (() => void) | undefined;
    unsubscribe = session.subscribe((snap) => {
      if (!ready(snap)) return;
      clearTimeout(timer);
      queueMicrotask(() => unsubscribe?.());
      resolve();
    });
  });
}

function snapshot(overrides: Partial<SnapshotInfo> = {}): SnapshotInfo {
  return {
    name: "golden",
    image: "ghcr.io/acme/base:1",
    sourceSandboxID: "sbx_1",
    createdAt: "2026-11-25T10:00:00Z",
    ...overrides,
  };
}

const RUNTIMES: RuntimeAvailabilityReport = {
  docker: { state: "available" },
  gvisor: { state: "off" },
  firecracker: { state: "unknown" },
};

describe("conditional form fields", () => {
  const form: FormView = {
    type: "form",
    fields: [
      { kind: "select", id: "image", label: "Image", options: [] },
      { kind: "text", id: "ref", label: "Ref", when: { image: "custom" } },
      { kind: "text", id: "path", label: "Path", when: { image: ["file", "dir"], mode: "file" } },
      { kind: "boolean", id: "flag", label: "Flag", when: { on: true } },
    ],
    submit: { id: "go", title: "Go" },
  };

  test("shows a field only while every condition holds", () => {
    const ids = (values: Record<string, string | boolean>) =>
      visibleFields(form, values).map((field) => field.id);
    expect(ids({ image: "ubuntu" })).toEqual(["image"]);
    expect(ids({ image: "custom" })).toEqual(["image", "ref"]);
    expect(ids({ image: "dir", mode: "file" })).toEqual(["image", "path"]);
    expect(ids({ image: "dir", mode: "paste" })).toEqual(["image"]);
    expect(ids({ image: "x", on: true })).toEqual(["image", "flag"]);
  });

  test("a list of conditions shows the field when any holds", () => {
    const field: FormField = {
      kind: "text",
      id: "cpu",
      label: "CPU",
      when: [
        { image: "ubuntu", size: "custom" },
        { image: "snapshot", snapshotSize: "custom" },
      ],
    };
    expect(fieldVisible(field, { image: "ubuntu", size: "custom" })).toBe(true);
    expect(fieldVisible(field, { image: "snapshot", size: "custom", snapshotSize: "x" })).toBe(
      false,
    );
    expect(fieldVisible(field, { image: "snapshot", snapshotSize: "custom" })).toBe(true);
  });

  test("a field without a condition always shows", () => {
    expect(fieldVisible({ kind: "text", id: "a", label: "A" }, {})).toBe(true);
  });
});

describe("sizes", () => {
  test("defines the four presets", () => {
    expect(
      SIZE_PRESETS.map((preset) => [preset.id, preset.cpu, preset.memoryMB, preset.diskGB]),
    ).toEqual([
      ["small", 2, 4096, 20],
      ["default", 4, 8192, 40],
      ["large", 8, 16384, 80],
      ["xlarge", 16, 32768, 160],
    ]);
  });

  test("moves and wraps through the choices", () => {
    expect(moveSize("small", 1)).toBe("default");
    expect(moveSize("xlarge", 1)).toBe("custom");
    expect(moveSize("small", -1)).toBe("custom");
  });

  test("turns presets and custom values into create options", () => {
    const custom = { size: "custom" as const, customCpu: "", customMemoryGB: "", customDiskGB: "" };
    expect(createSizeInput({ ...custom, size: "default" })).toEqual({
      cpu: 4,
      memoryMB: 8192,
      diskGB: 40,
    });
    expect(
      createSizeInput({ ...custom, customCpu: "0.5", customMemoryGB: "1.1", customDiskGB: "20" }),
    ).toEqual({ cpu: 0.5, memoryMB: 1126, diskGB: 20 });
    expect(createSizeInput(custom)).toEqual({});
    expect(() => createSizeInput({ ...custom, customMemoryGB: "0.0001" })).toThrow(
      "Memory must be at least 1 MB.",
    );
    expect(() => createSizeInput({ ...custom, customDiskGB: "1.5" })).toThrow(
      "Disk must be a whole number.",
    );
  });

  test("parses a new snapshot's optional size", () => {
    expect(newSnapshotSizeInput({ cpu: "", memoryGB: "", diskGB: "" })).toEqual({});
    expect(newSnapshotSizeInput({ cpu: "1.5", memoryGB: "1.5", diskGB: " 20 " })).toEqual({
      cpu: 1.5,
      memoryMB: 1536,
      diskGB: 20,
    });
    expect(() => newSnapshotSizeInput({ cpu: "", memoryGB: "0", diskGB: "" })).toThrow(
      "Memory must be a positive number.",
    );
  });
});

describe("snapshots", () => {
  test("asks before pausing a sandbox that may be running", () => {
    expect(createSnapshotNeedsConfirmation("started")).toBe(true);
    expect(createSnapshotNeedsConfirmation(null)).toBe(true);
    expect(createSnapshotNeedsConfirmation("stopped")).toBe(false);
    expect(createSnapshotNeedsConfirmation("destroyed")).toBe(false);
  });

  test("sorts newest, oldest and by name", () => {
    const list = [
      snapshot({ name: "b", createdAt: "2026-01-02T00:00:00Z" }),
      snapshot({ name: "a", createdAt: "2026-01-01T00:00:00Z" }),
      snapshot({ name: "c", createdAt: "2026-01-03T00:00:00Z" }),
    ];
    const names = (sort: "newest" | "oldest" | "name") =>
      sortSnapshots(list, sort).map((entry) => entry.name);
    expect(names("newest")).toEqual(["c", "b", "a"]);
    expect(names("oldest")).toEqual(["a", "b", "c"]);
    expect(names("name")).toEqual(["a", "b", "c"]);
  });
});

describe("dockerfiles", () => {
  let config: TempConfig;
  beforeEach(async () => {
    config = await tempConfig();
  });
  afterEach(async () => {
    await config.cleanup();
  });

  test("expands ~ and resolves relative paths", () => {
    expect(expandHomePath("~/Builds/Dockerfile", "/home/me")).toBe(
      join("/home/me", "Builds/Dockerfile"),
    );
    expect(resolveDockerfilePath("docker/Dockerfile", "/work", "/home/me")).toBe(
      resolve("/work", "docker/Dockerfile"),
    );
  });

  test("reads a file, a folder's Dockerfile or pasted text, and rejects empty ones", async () => {
    const dir = join(config.root, "app");
    await mkdir(dir);
    await writeFile(join(dir, "Dockerfile"), "FROM scratch\n");
    const read = (mode: "file" | "paste", path: string, contents = "") =>
      readDockerfileContents({
        dockerfileMode: mode,
        dockerfilePath: path,
        dockerfileContents: contents,
      });
    expect(await read("file", dir)).toBe("FROM scratch\n");
    expect(await read("file", join(dir, "Dockerfile"))).toBe("FROM scratch\n");
    expect(await read("paste", "", "FROM alpine\n")).toBe("FROM alpine\n");
    await expect(read("paste", "", "  ")).rejects.toThrow("Paste or type a Dockerfile.");
    await expect(read("file", "")).rejects.toThrow("Dockerfile path is required.");
    await writeFile(join(dir, "Empty"), " \n");
    await expect(read("file", join(dir, "Empty"))).rejects.toThrow("is empty");
  });
});

describe("new sandbox form", () => {
  test("hides the snapshot choices when there are none", () => {
    const fields = newSandboxFields([], RUNTIMES);
    expect(fields.map((field) => field.id)).not.toContain("snapshot");
    const image = fields.find((field) => field.id === "image");
    expect(image?.kind === "select" && image.options.map((o) => o.value)).not.toContain("snapshot");
  });

  test("preselects a snapshot and its size, and labels unavailable runtimes", () => {
    const fields = newSandboxFields([snapshot()], RUNTIMES, "golden");
    const byId = (id: string) => fields.find((field) => field.id === id);
    expect(byId("image")).toMatchObject({ value: "snapshot" });
    expect(byId("snapshot")).toMatchObject({ value: "golden", when: { image: "snapshot" } });
    expect(byId("snapshotSize")).toMatchObject({ value: "snapshot", when: { image: "snapshot" } });
    expect(byId("size")).toMatchObject({ value: "default" });
    const runtime = byId("runtime");
    expect(runtime?.kind === "select" && runtime.options.map((o) => o.label)).toEqual([
      "Default (the server's choice)",
      "Docker",
      "gVisor (disabled on this server)",
      "Firecracker",
    ]);
  });

  test("turns values into a create request", async () => {
    const snapshots = async () => [snapshot({ cpu: 2, memoryMB: 2048, diskGB: 30 })];
    expect(
      await newSandboxInput(
        { image: "ubuntu:24.04", size: "small", runtime: "default", stopIdle: "off", name: "" },
        snapshots,
      ),
    ).toEqual({ image: "ubuntu:24.04", cpu: 2, memoryMB: 4096, diskGB: 20 });
    expect(
      await newSandboxInput(
        {
          image: "snapshot",
          snapshot: "golden",
          snapshotSize: "snapshot",
          size: "large",
          runtime: "docker",
          stopIdle: "30m",
          name: " web ",
        },
        snapshots,
      ),
    ).toEqual<CreateSandboxInput>({
      name: "web",
      image: "golden",
      cpu: 2,
      memoryMB: 2048,
      diskGB: 30,
      lifecycle: { stopIfIdleForMS: 30 * 60 * 1000 },
      runtime: "docker",
    });
    await expect(newSandboxInput({ image: "custom", customImage: " " }, snapshots)).rejects.toThrow(
      "Image is required.",
    );
    // A size picked for a snapshot doesn't leak into another image's size.
    expect(
      await newSandboxInput(
        { image: "ubuntu:24.04", size: "small", snapshotSize: "snapshot" },
        snapshots,
      ),
    ).toEqual({ image: "ubuntu:24.04", cpu: 2, memoryMB: 4096, diskGB: 20 });
  });
});

describe("built-in views", () => {
  let config: TempConfig;
  let snapshots: SnapshotInfo[];
  let registered: RegisterSnapshotInput[];
  let created: CreateSandboxInput[];
  let host: PluginHost;

  beforeEach(async () => {
    config = await tempConfig();
    snapshots = [
      snapshot({ name: "base", createdAt: "2026-01-01T00:00:00Z" }),
      snapshot({ name: "web", createdAt: "2026-02-01T00:00:00Z", cpu: 2 }),
    ];
    registered = [];
    created = [];
    const fake = fakeApi();
    const core = {
      listSandboxes: async () => [
        {
          id: "sbx_1",
          name: "web",
          status: "started",
          image: "base",
          cpu: 2,
          memoryMB: 2048,
          diskGB: 20,
          createdAt: "",
          publicURL: "",
          exposedPorts: [],
        },
      ],
      getSandbox: async (id: string) => ({
        id,
        status: id === "sbx_stopped" ? "stopped" : "started",
      }),
      getRuntimeAvailability: async () => RUNTIMES,
      listSnapshots: async () => snapshots,
      getSnapshot: async (name: string) => {
        const found = snapshots.find((entry) => entry.name === name);
        if (!found) throw new Error(`No snapshot ${name}.`);
        return found;
      },
      deleteSnapshot: async (name: string) => {
        snapshots = snapshots.filter((entry) => entry.name !== name);
      },
      registerSnapshot: async (input: RegisterSnapshotInput) => {
        registered.push(input);
        return snapshot({ name: input.name });
      },
      createSnapshot: async (_id: string, name: string) => snapshot({ name }),
      createSandbox: async (input: CreateSandboxInput) => {
        created.push(input);
        return {
          sandbox: { id: "sbx_new", name: "fresh", status: "creating" },
          privateKey: "-----BEGIN KEY-----\n",
        };
      },
    } as unknown as CoreApi;
    host = new PluginHost({
      version: "0.4.0",
      api: fake.api,
      core,
      profile: { name: "default", apiUrl: "http://127.0.0.1:8080" },
      env: config.env,
    });
    await host.load();
  });

  afterEach(async () => {
    await host.dispose();
    await config.cleanup();
  });

  async function open(viewId: string, params: Record<string, string> = {}) {
    const session = new ViewSession(host, { pluginId: "lewdev", viewId }, params);
    await until(session, (snap) => !snap.loading);
    return session;
  }

  test("Snapshots is a home tab listing snapshots, newest first, and sorts", async () => {
    expect(host.homeTabs().map((tab) => `${tab.pluginId}:${tab.viewId}`)).toContain(
      "lewdev:snapshots",
    );
    const session = await open("snapshots");
    const titles = () => {
      const tree = session.snapshot.tree;
      return tree?.type === "list" ? tree.items?.map((item) => item.title) : null;
    };
    expect(titles()).toEqual(["web", "base"]);
    await session.action("sort", undefined);
    await until(session, () => titles()?.[0] === "base");
    expect(titles()).toEqual(["base", "web"]);
    session.close();
  });

  test("deleting a snapshot confirms, emits a change and goes back", async () => {
    const session = await open("snapshot", { name: "base" });
    const tree = session.snapshot.tree;
    const remove = tree?.type === "detail" ? tree.actions?.find((a) => a.id === "delete") : null;
    expect(remove?.confirm?.title).toBe("Delete snapshot base?");
    let changed = 0;
    host.events.on("lewdev.snapshots.changed", () => {
      changed += 1;
    });
    const outcome = await session.action("delete", undefined);
    expect(outcome.back).toBe(true);
    expect(changed).toBe(1);
    expect(snapshots.map((entry) => entry.name)).toEqual(["web"]);
    session.close();
  });

  test("New snapshot shows errors in the form and registers an image", async () => {
    const session = await open("new-snapshot");
    const missing = await session.action("create", undefined, {
      values: { name: "img", source: "image", image: "" },
    });
    expect(missing.back).toBeUndefined();
    await until(session, (snap) => snap.tree?.type === "form" && snap.tree.error !== undefined);
    const tree = session.snapshot.tree;
    expect(tree?.type === "form" && tree.error).toBe("Image reference is required.");
    const done = await session.action("create", undefined, {
      values: { name: "img", source: "image", image: "ubuntu:24.04", cpu: "2" },
    });
    expect(done.back).toBe(true);
    expect(registered).toEqual([{ name: "img", image: "ubuntu:24.04", cpu: 2 }]);
    session.close();
  });

  test("Create snapshot confirms only for a sandbox that may be running", async () => {
    const running = await open("create-snapshot", { sandboxId: "sbx_1", sandboxLabel: "web" });
    const tree = running.snapshot.tree;
    expect(tree?.type === "form" && tree.submit.confirm?.title).toBe("Snapshot web?");
    running.close();
    const stopped = await open("create-snapshot", { sandboxId: "sbx_stopped" });
    const quiet = stopped.snapshot.tree;
    expect(quiet?.type === "form" && quiet.submit.confirm).toBeUndefined();
    stopped.close();
    expect(host.sandboxActions().map((entry) => entry.contribution.id)).toContain(
      "create-snapshot",
    );
  });

  test("New sandbox creates, saves the key and opens the sandbox", async () => {
    const session = await open("new-sandbox", { snapshot: "web" });
    const outcome = await session.action("create", undefined, {
      values: { image: "snapshot", snapshot: "web", snapshotSize: "snapshot", stopIdle: "off" },
    });
    expect(outcome.openSandbox).toBe("sbx_new");
    expect(outcome.toast?.message).toBe("Created fresh.");
    expect(created).toEqual([{ image: "web", cpu: 2 }]);
    const key = await readFile(getKeyPath("sbx_new", config.env), "utf8").catch(() => null);
    expect(key).toBe("-----BEGIN KEY-----\n");
    session.close();
  });

  test("without a server the views say so instead of failing", async () => {
    const offline = new PluginHost({
      version: "0.4.0",
      api: null,
      profile: null,
      env: config.env,
    });
    await offline.load();
    const session = new ViewSession(offline, { pluginId: "lewdev", viewId: "snapshots" }, {});
    await until(session, (snap) => !snap.loading);
    expect(session.snapshot.tree?.type).toBe("message");
    session.close();
    await offline.dispose();
  });
});

describe("profiles", () => {
  let config: TempConfig;
  let probed: { apiUrl: string; apiToken: string }[];
  let refuse: boolean;

  async function hostFor(profile: string | null): Promise<PluginHost> {
    const loaded = await loadConfig(config.env, profile ? { profile } : {});
    const host = new PluginHost({
      version: "0.4.0",
      api: null,
      core: {
        whoami: async () => ({ role: "admin", principalName: "ci-token" }),
      } as unknown as CoreApi,
      profile:
        loaded.config && loaded.profile
          ? { name: loaded.profile, apiUrl: loaded.config.apiUrl }
          : null,
      env: config.env,
      probeServer: async (server) => {
        probed.push(server);
        if (refuse) throw new Error("401 Unauthorized");
      },
    });
    await host.load();
    return host;
  }

  beforeEach(async () => {
    config = await tempConfig();
    probed = [];
    refuse = false;
    await saveConfig({ apiUrl: "https://eu.example.com", apiToken: "tok-eu" }, config.env, {
      profile: "eu",
    });
  });

  afterEach(async () => {
    await config.cleanup();
  });

  test("a new profile's name comes from its server, and duplicates are refused", () => {
    expect(
      newProfileInput({ name: "", apiUrl: "us-east.example.com", apiToken: "t" }, ["eu"]),
    ).toEqual({ name: "us-east", apiUrl: "http://us-east.example.com", apiToken: "t" });
    expect(() =>
      newProfileInput({ name: "EU", apiUrl: "https://x.example.com", apiToken: "t" }, ["eu"]),
    ).toThrow("already exists");
    expect(() => newProfileInput({ name: "", apiUrl: "", apiToken: "t" }, [])).toThrow(
      "API URL is required.",
    );
  });

  test("environment overrides lock profiles", () => {
    expect(profileOverride({})).toBeNull();
    expect(profileOverride({ SB_API_TOKEN: "x" })).toContain("SB_API_TOKEN is set");
  });

  test("New profile checks the token, saves it without activating, and asks to switch", async () => {
    const host = await hostFor(null);
    const session = new ViewSession(host, { pluginId: "lewdev", viewId: "new-profile" }, {});
    await until(session, (snap) => snap.tree?.type === "form");
    const values = { apiUrl: "https://us.example.com", apiToken: "tok-us", name: "" };

    refuse = true;
    let outcome = await session.action("create", {}, { values });
    expect(outcome.switchProfile).toBeUndefined();
    await until(session, (snap) => (snap.tree as FormView).error?.includes("401") === true);
    expect((await listProfiles(config.env)).map((p) => p.name)).toEqual(["eu"]);

    refuse = false;
    outcome = await session.action("create", {}, { values });
    expect(outcome.switchProfile).toBe("us");
    expect(probed.at(-1)).toEqual({ apiUrl: "https://us.example.com", apiToken: "tok-us" });
    const profiles = await listProfiles(config.env);
    expect(profiles.map((p) => [p.name, p.active])).toEqual([
      ["eu", true],
      ["us", false],
    ]);
    // The token never reaches the view tree.
    expect(JSON.stringify(session.snapshot)).not.toContain("tok-us");
    session.close();
    await host.dispose();
  });

  test("Profile settings shows the account and deletes to the next profile", async () => {
    await saveConfig({ apiUrl: "https://us.example.com", apiToken: "tok-us" }, config.env, {
      profile: "us",
    });
    const host = await hostFor("us");
    const session = new ViewSession(host, { pluginId: "lewdev", viewId: "profile" }, {});
    await until(session, (snap) => snap.tree?.type === "detail");
    const text = JSON.stringify(session.snapshot.tree);
    expect(text).toContain("ci-token");
    expect(text).not.toContain("tok-us");
    const outcome = await session.action("delete", {});
    expect(outcome.switchProfile).toBe("eu");
    expect((await listProfiles(config.env)).map((p) => p.name)).toEqual(["eu"]);
    session.close();
    await host.dispose();
  });
});
