/**
 * A fake plugin context for plugin tests: an in-memory sandbox file system,
 * recorded exec calls, settings, secrets, services and events. No server,
 * no lewdev host.
 */
import type {
  AgentEvent,
  CompanionHandle,
  CompanionStatus,
  CreateSessionOptions,
  ExecResult,
  PluginContext,
  SandboxHandle,
  SessionSummary,
} from "./plugin.js";
import type { Json, JsonObject, Tone } from "./views.js";

export interface FakeSandboxState {
  files: Map<string, { content: string; mode?: number }>;
  exec: string[];
  /** Answers for exec by exact command or by a matching function. */
  execAnswers: ((command: string) => ExecResult | undefined)[];
  sessions: SessionSummary[];
  /** What each session was created with, in order. */
  sessionsCreated: CreateSessionOptions[];
  companionCommands: JsonObject[];
  companionAnswers: ((request: JsonObject) => JsonObject | undefined)[];
  cache: Map<string, Json>;
}

export interface TestContextOptions {
  pluginId?: string;
  settings?: Record<string, Json>;
  secrets?: Record<string, string>;
  services?: Record<string, unknown>;
  storageDir?: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface TestContext {
  ctx: PluginContext;
  sandboxes: Map<string, FakeSandboxState>;
  sandboxState(id: string): FakeSandboxState;
  toasts: { message: string; tone: Tone }[];
  emitted: { name: string; data: Json | undefined }[];
  logs: { level: string; message: string }[];
  hooksRun: { name: string; payload: Json }[];
  settings: Record<string, Json>;
  secrets: Record<string, string>;
  /** Pushes events to a companion follower. */
  pushEvents(sandboxId: string, conversation: string, events: AgentEvent[]): void;
}

function emptySandbox(): FakeSandboxState {
  return {
    files: new Map(),
    exec: [],
    execAnswers: [],
    sessions: [],
    sessionsCreated: [],
    companionCommands: [],
    companionAnswers: [],
    cache: new Map(),
  };
}

export function createTestContext(options: TestContextOptions = {}): TestContext {
  const sandboxes = new Map<string, FakeSandboxState>();
  const state = (id: string): FakeSandboxState => {
    let entry = sandboxes.get(id);
    if (!entry) {
      entry = emptySandbox();
      sandboxes.set(id, entry);
    }
    return entry;
  };
  const toasts: TestContext["toasts"] = [];
  const emitted: TestContext["emitted"] = [];
  const logs: TestContext["logs"] = [];
  const hooksRun: TestContext["hooksRun"] = [];
  const settings: Record<string, Json> = { ...(options.settings ?? {}) };
  const secrets: Record<string, string> = { ...(options.secrets ?? {}) };
  const handlers = new Map<string, Set<(data: Json | undefined) => void>>();
  const followers = new Map<string, Set<(events: AgentEvent[]) => void>>();

  const companion = (sandboxId: string): CompanionHandle => {
    const status: CompanionStatus = {
      installed: true,
      version: "test",
      daemon: true,
      connected: true,
      conversations: [],
    };
    return {
      ensure: async () => status,
      status: () => status,
      command: async (request) => {
        const s = state(sandboxId);
        s.companionCommands.push(request);
        for (const answer of s.companionAnswers) {
          const result = answer(request);
          if (result) return result;
        }
        return { ok: true };
      },
      follow: (conversation, _after, onEvents) => {
        const key = `${sandboxId}/${conversation}`;
        let set = followers.get(key);
        if (!set) {
          set = new Set();
          followers.set(key, set);
        }
        set.add(onEvents);
        return () => set.delete(onEvents);
      },
      writeCache: async (path, data) => {
        state(sandboxId).cache.set(path, data);
      },
    };
  };

  const sandbox = (id: string): SandboxHandle => ({
    id,
    exec: async (command) => {
      const s = state(id);
      s.exec.push(command);
      for (const answer of s.execAnswers) {
        const result = answer(command);
        if (result) return result;
      }
      return { stdout: "", stderr: "", exitCode: 0, timedOut: false };
    },
    files: {
      read: async (path) => {
        const file = state(id).files.get(path);
        if (!file) throw new Error(`no such file: ${path}`);
        return file.content;
      },
      write: async (path, data, writeOptions) => {
        state(id).files.set(path, {
          content: data,
          ...(writeOptions?.mode ? { mode: writeOptions.mode } : {}),
        });
      },
      exists: async (path) => state(id).files.has(path),
      mkdir: async () => {},
      remove: async (path) => {
        state(id).files.delete(path);
      },
    },
    sessions: {
      list: async () => state(id).sessions,
      create: async (create) => {
        const session = {
          id: `ses_${state(id).sessions.length + 1}`,
          name: create.name,
          status: "running",
          pty: true,
          createdAt: new Date().toISOString(),
        };
        state(id).sessions.push(session);
        state(id).sessionsCreated.push(create);
        return session;
      },
      kill: async (sessionId) => {
        const s = state(id);
        s.sessions = s.sessions.filter((entry) => entry.id !== sessionId);
      },
      log: async () => "",
    },
    companion: companion(id),
  });

  const ctx: PluginContext = {
    pluginId: options.pluginId ?? "test",
    profile: { name: "default", apiUrl: "https://aerolvm.test" },
    principal: { kind: "local" },
    sandboxes: {
      list: async () => [...sandboxes.keys()].map((id) => ({ id, name: id, status: "running" })),
      get: async (id) => ({ id, name: id, status: "running" }),
    },
    sandbox,
    settings: {
      get: async () => ({ ...settings }),
      set: async (values) => {
        Object.assign(settings, values);
      },
    },
    secrets: {
      get: async (key) => secrets[key] ?? null,
      set: async (key, value) => {
        secrets[key] = value;
      },
      delete: async (key) => {
        delete secrets[key];
      },
    },
    storage: { dir: options.storageDir ?? "/tmp/lewdev-plugin-test" },
    fetch: options.fetch ?? ((url, init) => fetch(url, init)),
    services: { get: <T>(name: string) => options.services?.[name] as T | undefined },
    events: {
      emit: (name, data) => {
        emitted.push({ name, data });
        for (const handler of handlers.get(name) ?? []) handler(data);
      },
      on: (name, handler) => {
        let set = handlers.get(name);
        if (!set) {
          set = new Set();
          handlers.set(name, set);
        }
        set.add(handler);
        return () => set.delete(handler);
      },
    },
    ui: { toast: (message, tone) => toasts.push({ message, tone: tone ?? "default" }) },
    hooks: {
      run: async (name, payload) => {
        hooksRun.push({ name, payload: payload as unknown as Json });
        return [];
      },
    },
    log: {
      info: (message) => logs.push({ level: "info", message }),
      warn: (message) => logs.push({ level: "warn", message }),
      error: (message) => logs.push({ level: "error", message }),
    },
  };

  return {
    ctx,
    sandboxes,
    sandboxState: state,
    toasts,
    emitted,
    logs,
    hooksRun,
    settings,
    secrets,
    pushEvents(sandboxId, conversation, events) {
      for (const follower of followers.get(`${sandboxId}/${conversation}`) ?? []) follower(events);
    },
  };
}
