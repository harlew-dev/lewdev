/**
 * One browser connection: JSON-RPC over a WebSocket. The browser sends
 * `{id, method, params}` and gets `{id, result}` or `{id, error}`; the server
 * pushes `{event, data}` for view snapshots, terminal output and toasts.
 */
import {
  describeError,
  findReattachSession,
  listProfiles,
  LEWDEV_SESSION_NAME,
  type LewdevApi,
  nextShellSessionName,
  type TerminalSessionAttachHandle,
} from "@lewdev/core";
import {
  type ActionOutcome,
  type PluginHost,
  profileOverride,
  runPluginAction,
  ViewSession,
} from "@lewdev/host";
import type { Json, JsonObject, ViewParams } from "@lewdev/plugin-api";

export type ServerApi = Pick<
  LewdevApi,
  | "listSandboxes"
  | "getSandbox"
  | "startSandbox"
  | "stopSandbox"
  | "restartSandbox"
  | "listSessions"
  | "createSession"
  | "attachSession"
>;

export interface RpcContext {
  host: PluginHost;
  api: ServerApi | null;
  version: string;
  profile: { name: string; apiUrl: string } | null;
  /**
   * Switches to another saved profile. The server rebuilds its context and
   * closes every connection; browsers reconnect to the new one.
   */
  switchProfile?: (name: string) => Promise<void>;
}

export class RpcError extends Error {
  override name = "RpcError";
}

const MAX_VIEWS = 64;
const MAX_TERMINALS = 8;

function str(params: JsonObject, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || value === "") throw new RpcError(`${key} is required.`);
  return value;
}

function optionalStr(params: JsonObject, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function int(params: JsonObject, key: string, fallback: number, min: number, max: number): number {
  const value = params[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function obj(params: JsonObject, key: string): JsonObject {
  const value = params[key];
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** Only scalar view params cross from the browser; the server adds the sandbox label. */
function viewParams(raw: JsonObject): ViewParams {
  const out: ViewParams = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    }
  }
  return out;
}

export class Connection {
  readonly #ctx: RpcContext;
  readonly #send: (message: Json) => void;
  readonly #views = new Map<string, { session: ViewSession; unsubscribe: () => void }>();
  readonly #terminals = new Map<string, TerminalSessionAttachHandle>();
  readonly #removeUi: () => void;
  #nextTerminal = 1;
  #closed = false;

  constructor(ctx: RpcContext, send: (message: Json) => void) {
    this.#ctx = ctx;
    this.#send = send;
    this.#removeUi = ctx.host.addUi({
      toast: (toast) =>
        this.#event("toast", { message: toast.message, tone: toast.tone ?? "default" }),
    });
  }

  #event(event: string, data: Json): void {
    if (!this.#closed) this.#send({ event, data });
  }

  async handle(raw: string): Promise<void> {
    let message: { id?: unknown; method?: unknown; params?: unknown };
    try {
      message = JSON.parse(raw);
    } catch {
      this.#send({ id: null, error: { message: "Bad JSON." } });
      return;
    }
    const id = typeof message.id === "number" || typeof message.id === "string" ? message.id : null;
    const method = typeof message.method === "string" ? message.method : "";
    const params =
      message.params && typeof message.params === "object" && !Array.isArray(message.params)
        ? (message.params as JsonObject)
        : {};
    try {
      const result = await this.#dispatch(method, params);
      if (id !== null && !this.#closed) this.#send({ id, result: result ?? null });
    } catch (error) {
      if (id !== null && !this.#closed)
        this.#send({ id, error: { message: describeError(error) } });
    }
  }

  #requireApi(): ServerApi {
    if (!this.#ctx.api)
      throw new RpcError("lewdev isn't connected to an AerolVM server. Run lewdev to set one up.");
    return this.#ctx.api;
  }

  async #dispatch(method: string, params: JsonObject): Promise<Json | undefined> {
    const { host } = this.#ctx;
    switch (method) {
      case "hello":
        return this.#hello();
      case "profile.switch": {
        if (!this.#ctx.switchProfile) throw new RpcError("Switching profiles isn't available.");
        const override = profileOverride(host.env);
        if (override) throw new RpcError(override);
        await this.#ctx.switchProfile(str(params, "name"));
        return { ok: true };
      }
      case "sandboxes.list":
        return (await this.#requireApi().listSandboxes()) as unknown as Json;
      case "sandbox.get":
        return (await this.#requireApi().getSandbox(str(params, "id"))) as unknown as Json;
      case "sandbox.power": {
        const api = this.#requireApi();
        const id = str(params, "id");
        const op = str(params, "op");
        if (op === "start") await api.startSandbox(id);
        else if (op === "stop") await api.stopSandbox(id);
        else if (op === "restart") await api.restartSandbox(id);
        else throw new RpcError(`Unknown power operation ${op}.`);
        if (op !== "stop") await host.runHook("sandbox.started", { sandboxId: id });
        return { ok: true };
      }
      case "view.open":
        return this.#openView(params);
      case "view.action":
        return this.#viewAction(params);
      case "view.refresh": {
        const view = this.#views.get(str(params, "handle"));
        if (!view) throw new RpcError("That view is closed.");
        await view.session.render();
        return { ok: true };
      }
      case "view.close": {
        this.#closeView(str(params, "handle"));
        return { ok: true };
      }
      case "action.run": {
        const pluginId = str(params, "pluginId");
        const actionId = str(params, "actionId");
        const sandboxId = str(params, "sandboxId");
        const registered = host.findAction(pluginId, actionId);
        if (!registered) throw new RpcError("That action isn't available.");
        if (registered.contribution.confirm && params.confirmed !== true) {
          throw new RpcError("This action needs confirming.");
        }
        return outcomeJson(await runPluginAction(host, pluginId, actionId, { sandboxId }));
      }
      case "terminal.open":
        return this.#openTerminal(params);
      case "terminal.input": {
        const data = params.data;
        if (typeof data !== "string" || data.length > 64 * 1024)
          throw new RpcError("Bad terminal input.");
        this.#terminal(params).write(data);
        return undefined;
      }
      case "terminal.resize": {
        this.#terminal(params).resize(
          int(params, "cols", 80, 10, 500),
          int(params, "rows", 24, 4, 300),
        );
        return undefined;
      }
      case "terminal.close": {
        const tid = str(params, "tid");
        this.#terminals.get(tid)?.close();
        this.#terminals.delete(tid);
        return { ok: true };
      }
      default:
        throw new RpcError(`Unknown method ${method}.`);
    }
  }

  async #hello(): Promise<Json> {
    const { host } = this.#ctx;
    let profiles: { name: string; apiUrl: string }[] = [];
    try {
      profiles = (await listProfiles(host.env)).map(({ name, apiUrl }) => ({ name, apiUrl }));
    } catch {
      // An unreadable config lists none; the current profile still shows.
    }
    const tab = (entry: { pluginId: string; viewId: string }) => ({
      pluginId: entry.pluginId,
      viewId: entry.viewId,
      title: host.viewTitle(entry, {}),
    });
    return {
      version: this.#ctx.version,
      profile: this.#ctx.profile,
      profiles,
      profilesLocked: this.#ctx.switchProfile
        ? profileOverride(host.env)
        : "Switching profiles isn't available.",
      connected: this.#ctx.api !== null,
      homeTabs: host.homeTabs().map(tab),
      sandboxTabs: host.sandboxTabs().map(tab),
      sandboxActions: host.sandboxActions().map(({ pluginId, contribution }) => ({
        pluginId,
        id: contribution.id,
        title: contribution.title,
        description: contribution.description ?? null,
        style: contribution.style ?? "default",
        confirm: (contribution.confirm as unknown as Json) ?? null,
      })),
    };
  }

  async #openView(params: JsonObject): Promise<Json> {
    if (this.#views.size >= MAX_VIEWS) throw new RpcError("Too many open views.");
    const ref = { pluginId: str(params, "pluginId"), viewId: str(params, "viewId") };
    if (!this.#ctx.host.findView(ref))
      throw new RpcError(`There's no view ${ref.pluginId}:${ref.viewId}.`);
    const session = new ViewSession(this.#ctx.host, ref, viewParams(obj(params, "params")));
    const unsubscribe = session.subscribe((snapshot) =>
      this.#event("view.snapshot", { handle: session.id, snapshot: snapshot as unknown as Json }),
    );
    this.#views.set(session.id, { session, unsubscribe });
    await session.render();
    return { handle: session.id, snapshot: session.snapshot as unknown as Json };
  }

  async #viewAction(params: JsonObject): Promise<Json> {
    const view = this.#views.get(str(params, "handle"));
    if (!view) throw new RpcError("That view is closed.");
    const actionId = str(params, "actionId");
    const args = obj(params, "args");
    const action = view.session.findAction(actionId, args);
    if (action?.confirm && params.confirmed !== true)
      throw new RpcError("This action needs confirming.");
    const client: { values?: Record<string, string | boolean | string[]>; text?: string } = {};
    if (params.values && typeof params.values === "object" && !Array.isArray(params.values)) {
      client.values = params.values as Record<string, string | boolean | string[]>;
    }
    if (typeof params.text === "string") client.text = params.text;
    return outcomeJson(await view.session.action(actionId, args, client));
  }

  #closeView(handle: string): void {
    const view = this.#views.get(handle);
    if (!view) return;
    view.unsubscribe();
    view.session.close();
    this.#views.delete(handle);
  }

  #terminal(params: JsonObject): TerminalSessionAttachHandle {
    const handle = this.#terminals.get(str(params, "tid"));
    if (!handle) throw new RpcError("That terminal is closed.");
    return handle;
  }

  async #openTerminal(params: JsonObject): Promise<Json> {
    if (this.#terminals.size >= MAX_TERMINALS) throw new RpcError("Too many open terminals.");
    const api = this.#requireApi();
    const sandboxId = str(params, "sandboxId");
    const cols = int(params, "cols", 100, 10, 500);
    const rows = int(params, "rows", 30, 4, 300);
    let sessionId = optionalStr(params, "sessionId");
    if (!sessionId) {
      const sessions = await api.listSessions(sandboxId);
      const existing = params.newShell === true ? undefined : findReattachSession(sessions);
      if (existing) {
        sessionId = existing.id;
      } else {
        const created = await api.createSession(sandboxId, {
          name: params.newShell === true ? nextShellSessionName(sessions) : LEWDEV_SESSION_NAME,
          pty: true,
          workDir: "/root",
          cols,
          rows,
        });
        sessionId = created.id;
      }
    }
    const tid = `t${this.#nextTerminal++}`;
    const output = (chunk: Uint8Array) =>
      this.#event("terminal.data", { tid, data: Buffer.from(chunk).toString("base64") });
    const handle = api.attachSession(sandboxId, sessionId, {
      cols,
      rows,
      onStdout: output,
      onStderr: output,
      onError: (message) => this.#event("terminal.error", { tid, message }),
    });
    this.#terminals.set(tid, handle);
    void handle.done
      .then((info) => this.#event("terminal.exit", { tid, code: info.code }))
      .catch((error: unknown) =>
        this.#event("terminal.error", { tid, message: describeError(error) }),
      )
      .finally(() => this.#terminals.delete(tid));
    return { tid, sessionId };
  }

  /** Closes every view and detaches every terminal; sessions keep running. */
  close(): void {
    this.#closed = true;
    this.#removeUi();
    for (const handle of [...this.#views.keys()]) this.#closeView(handle);
    for (const terminal of this.#terminals.values()) {
      try {
        terminal.close();
      } catch {
        // Already gone.
      }
    }
    this.#terminals.clear();
  }
}

function outcomeJson(outcome: ActionOutcome): Json {
  return outcome as unknown as Json;
}
