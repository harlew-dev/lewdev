import type { Json, JsonObject, Tone, View } from "./views.js";

/** The plugin API major version this package describes. */
export const PLUGIN_API_VERSION = 0;

export type Permission =
  | "sandbox.exec"
  | "sandbox.files"
  | "sandbox.sessions"
  | "sandbox.companion"
  | "storage"
  | "agentTools";

export const PERMISSIONS: readonly Permission[] = [
  "sandbox.exec",
  "sandbox.files",
  "sandbox.sessions",
  "sandbox.companion",
  "storage",
  "agentTools",
];

/** `lewdev-plugin.json`. Read without loading the plugin's code. */
export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  apiVersion: number;
  engines?: { lewdev?: string };
  main: string;
  permissions?: Permission[];
  /** Origins `ctx.fetch` may reach besides URLs held in `url` settings. */
  network?: string[];
  /** Plugins this one can't work without, with a version range. */
  requires?: Record<string, string>;
  /** Services it uses when another plugin provides them. */
  uses?: Record<string, string>;
  provides?: string[];
  /** Base64 Ed25519 SPKI public key for third-party signed releases. */
  publicKey?: string;
}

// ---------------------------------------------------------------- settings

export type SettingSpec =
  | { type: "string" | "url"; label: string; help?: string; default?: string }
  | { type: "secret"; label: string; help?: string }
  | { type: "boolean"; label: string; help?: string; default?: boolean }
  | {
      type: "select";
      label: string;
      help?: string;
      options: { value: string; label: string }[];
      default?: string;
    };

// ---------------------------------------------------------------- context

export interface SandboxSummary {
  id: string;
  name: string | null;
  status: string;
  runtime?: string;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
}

export interface SessionSummary {
  id: string;
  name: string;
  status: string;
  pty: boolean;
  createdAt: string;
}

export interface CreateSessionOptions {
  name: string;
  /** Run through a login shell: `bash -lc <command>`. */
  command: string;
  workDir?: string;
  env?: Record<string, string>;
  cols?: number;
  rows?: number;
}

/** A conversation event as agentd numbers it. Fields beyond these vary by `type`. */
export interface AgentEvent {
  id: number;
  type: string;
  at?: string;
  turn?: number;
  message?: string;
  [field: string]: Json | undefined;
}

export interface CompanionStatus {
  installed: boolean;
  version: string | null;
  daemon: boolean;
  connected: boolean;
  conversations: { id: string; events_through: number; state: string }[];
}

export interface CompanionHandle {
  /** Installs or upgrades lewdev-sandbox, starts agentd and connects the channel. */
  ensure(): Promise<CompanionStatus>;
  status(): CompanionStatus;
  /** Sends one agentd command (legacy Request shape) and returns its Response. */
  command(request: JsonObject, options?: { timeoutMs?: number }): Promise<JsonObject>;
  /** Streams a conversation's events after `after`; returns an unsubscribe function. */
  follow(conversation: string, after: number, onEvents: (events: AgentEvent[]) => void): () => void;
  /** Writes a file under /root/.lewdev/cache/ for offline agent tools. */
  writeCache(relativePath: string, data: Json): Promise<void>;
}

export interface SandboxHandle {
  readonly id: string;
  exec(command: string, options?: { timeoutSeconds?: number }): Promise<ExecResult>;
  files: {
    read(path: string): Promise<string>;
    write(path: string, data: string, options?: { mode?: number }): Promise<void>;
    exists(path: string): Promise<boolean>;
    mkdir(path: string): Promise<void>;
    remove(path: string): Promise<void>;
  };
  sessions: {
    list(): Promise<SessionSummary[]>;
    create(options: CreateSessionOptions): Promise<SessionSummary>;
    kill(sessionId: string): Promise<void>;
    log(sessionId: string): Promise<string>;
  };
  companion: CompanionHandle;
}

export interface Logger {
  info(message: string, fields?: JsonObject): void;
  warn(message: string, fields?: JsonObject): void;
  error(message: string, fields?: JsonObject): void;
}

export interface PluginContext {
  readonly pluginId: string;
  readonly profile: { name: string; apiUrl: string } | null;
  readonly principal: { kind: "local" };
  sandboxes: {
    list(): Promise<SandboxSummary[]>;
    get(id: string): Promise<SandboxSummary>;
  };
  sandbox(id: string): SandboxHandle;
  settings: {
    get(): Promise<Record<string, Json>>;
    set(values: Record<string, Json>): Promise<void>;
  };
  secrets: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
  };
  /** A private directory for this plugin and profile; open SQLite files here. */
  storage: { dir: string };
  fetch(url: string, init?: RequestInit): Promise<Response>;
  services: { get<T>(name: string): T | undefined };
  events: {
    emit(name: string, data?: Json): void;
    on(name: string, handler: (data: Json | undefined) => void): () => void;
  };
  ui: { toast(message: string, tone?: Tone): void };
  /**
   * Runs other plugins' handlers for hooks a plugin may start: a coding agent
   * about to start, a turn that finished. Returns the first cancel reason.
   */
  hooks: {
    run<K extends PluginHookName>(name: K, payload: HookPayloads[K]): Promise<HookResult[]>;
  };
  log: Logger;
}

// ---------------------------------------------------------------- contributions

export type ViewPlacement = "sandbox-tab" | "home-tab" | "page";

export interface ViewParams {
  /** Set for sandbox tabs and pages opened from a sandbox. */
  sandboxId?: string;
  sandboxLabel?: string;
  [key: string]: Json | undefined;
}

export interface NavigateTarget {
  /** A view id of this plugin, or `<plugin>:<view>`. */
  view: string;
  params?: ViewParams;
}

/** A terminal to attach to; the frontend opens its own terminal. */
export interface TerminalTarget {
  sandboxId: string;
  sessionId: string;
  label?: string;
}

export interface ActionResult {
  state?: Json;
  navigate?: NavigateTarget;
  terminal?: TerminalTarget;
  toast?: { message: string; tone?: Tone };
  /** Close this view and go back. */
  back?: boolean;
  /** Close every page and return to the home tab it was opened from. */
  home?: boolean;
  /** Open this sandbox's page in place of every open page. */
  openSandbox?: string;
  /** Switch lewdev to this saved profile (built-in pages only); the UI reloads around it. */
  switchProfile?: string;
}

export type ActionHandler<S> = (
  ctx: PluginContext,
  state: S,
  args: JsonObject,
  params: ViewParams,
) => Promise<ActionResult | undefined> | ActionResult | undefined;

export interface ViewContribution<S extends Json = Json> {
  id: string;
  /** A string, or a function of the params for pages. */
  title: string | ((params: ViewParams) => string);
  placement: ViewPlacement;
  /** Sort key among sandbox and home tabs; built-ins use 10–90. */
  order?: number;
  initialState?: S;
  render(ctx: PluginContext, state: S, params: ViewParams): View | Promise<View>;
  onAction?: Record<string, ActionHandler<S>>;
  /** Event names (`ctx.events`) that trigger a re-render. */
  watch?: string[];
  /** Re-render on a timer, in milliseconds (minimum 500). */
  refreshEvery?: number;
}

export interface ActionContribution {
  id: string;
  title: string;
  description?: string;
  /** `sandbox` actions appear on the sandbox page and receive `params.sandboxId`. */
  scope: "global" | "sandbox";
  style?: "default" | "destructive";
  confirm?: { title: string; body: string; confirmLabel?: string };
  run(ctx: PluginContext, args: JsonObject, params: ViewParams): Promise<ActionResult | undefined>;
}

export interface CommandIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

export interface CommandContribution {
  name: string;
  summary: string;
  usage?: string;
  /** Returns the exit code. */
  run(ctx: PluginContext, argv: string[], io: CommandIo): Promise<number>;
}

export interface HookPayloads {
  "app.start": { profile: string | null };
  "sandbox.created": { sandboxId: string };
  "sandbox.started": { sandboxId: string };
  "sandbox.beforeDelete": { sandboxId: string };
  "sandbox.deleted": { sandboxId: string };
  "snapshot.before": { sandboxId: string };
  "agent.beforeStart": { sandboxId: string; agent: string };
  "turn.finished": {
    sandboxId: string;
    conversationId: string;
    stopReason: string;
    text: string;
  };
}

export type HookName = keyof HookPayloads;

/** The hooks a plugin may start; the rest are lewdev's own. */
export const PLUGIN_HOOKS = ["agent.beforeStart", "turn.finished"] as const;
export type PluginHookName = (typeof PLUGIN_HOOKS)[number];

export interface HookResult {
  /** For `before` hooks: refuse the action, with a reason. */
  cancel?: string;
  /** For `agent.beforeStart`: what to give the agent. */
  env?: Record<string, string>;
  files?: { path: string; content: string; mode?: number }[];
}

export type HookHandler<K extends HookName> = (
  ctx: PluginContext,
  payload: HookPayloads[K],
) => Promise<HookResult | undefined> | HookResult | undefined;

export interface AgentToolCaller {
  sandboxId: string;
  conversation?: string;
  agent?: string;
  /**
   * Set when the call was queued in the sandbox while lewdev was away: the
   * id the agent was given then. Tools that create things use it as the new
   * thing's id, and skip a call they already ran.
   */
  queuedId?: string;
  /** For a queued call: when the agent made it. */
  queuedAt?: string;
}

export interface AgentTool {
  name: string;
  description: string;
  inputSchema: JsonObject;
  /** What the sandbox does with a call while lewdev isn't connected. */
  offline: "queue" | "cache" | "fail";
  /** For `cache`: the file under /root/.lewdev/cache/ that answers it. */
  cacheFile?: string;
  run(ctx: PluginContext, input: JsonObject, caller: AgentToolCaller): Promise<Json>;
}

export interface PluginDefinition {
  settings?: Record<string, SettingSpec>;
  views?: ViewContribution<never>[];
  actions?: ActionContribution[];
  commands?: CommandContribution[];
  hooks?: { [K in HookName]?: HookHandler<K> };
  services?: Record<string, (ctx: PluginContext) => unknown>;
  agentTools?: AgentTool[];
  activate?(ctx: PluginContext): Promise<void> | void;
  deactivate?(): Promise<void> | void;
}

/**
 * Declares a plugin. The identity function exists for typing: views keep
 * their own state type.
 */
export function definePlugin(definition: PluginDefinition): PluginDefinition {
  return definition;
}

/** Declares a view with its state type checked against its handlers. */
export function defineView<S extends Json>(view: ViewContribution<S>): ViewContribution<never> {
  return view as unknown as ViewContribution<never>;
}
