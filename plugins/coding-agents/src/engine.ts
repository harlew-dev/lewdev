/**
 * Drives agentd through the sandbox companion: prepares an agent, starts and
 * prompts conversations, follows their events into the store, and answers
 * approvals. One engine per plugin context (that is, per profile).
 */
import { randomBytes } from "node:crypto";

import type {
  AgentEvent,
  AgentsService,
  ConversationSummary,
  JsonObject,
  PluginContext,
  StartConversationInput,
} from "@lewdev/plugin-api";

import { AGENTS, agentSpec } from "./specs.js";
import { type Conversation, type ConversationStatus, ConversationStore } from "./store.js";
import { nextStatus, turnText } from "./transcript.js";

/** Emitted on ctx.events when a conversation changes; views watch it. */
export const CHANGED = "coding-agents.changed";

const PREPARE_TIMEOUT_MS = 15 * 60_000;
const COMMAND_TIMEOUT_MS = 60_000;

export interface PrepareState {
  state: "missing" | "installing" | "ready" | "failed";
  step?: string;
  error?: string;
  cliBin?: string;
}

export class AgentError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

function newId(prefix: string): string {
  return `${prefix}_${randomBytes(9)
    .toString("base64url")
    .replace(/[^A-Za-z0-9]/g, "x")}`;
}

function check(response: JsonObject): JsonObject {
  if (response.ok) return response;
  const error = (response.error ?? {}) as JsonObject;
  throw new AgentError(
    String(error.message ?? "The agent didn't answer."),
    error.code ? String(error.code) : undefined,
  );
}

export function summary(conversation: Conversation): ConversationSummary {
  return {
    id: conversation.id,
    sandboxId: conversation.sandboxId,
    agent: conversation.agent,
    title: conversation.title || "Untitled",
    status: conversation.status,
    ...(conversation.taskId ? { taskId: conversation.taskId } : {}),
    updatedAt: conversation.updatedAt,
  };
}

export class Engine implements AgentsService {
  readonly store: ConversationStore;
  readonly #ctx: PluginContext;
  readonly #following = new Map<string, () => void>();
  readonly #prepared = new Map<string, PrepareState>();
  readonly #preparing = new Map<string, Promise<PrepareState>>();

  constructor(ctx: PluginContext, store?: ConversationStore) {
    this.#ctx = ctx;
    this.store = store ?? new ConversationStore(ctx.storage.dir);
  }

  dispose(): void {
    for (const stop of this.#following.values()) stop();
    this.#following.clear();
    this.store.close();
  }

  agents(): { id: string; name: string }[] {
    return AGENTS.map((agent) => ({ id: agent.id, name: agent.name }));
  }

  prepareState(sandboxId: string, agent: string): PrepareState {
    return this.#prepared.get(`${sandboxId}/${agent}`) ?? { state: "missing" };
  }

  /** Installs what the agent needs in the sandbox, once at a time. */
  prepare(sandboxId: string, agent: string): Promise<PrepareState> {
    const key = `${sandboxId}/${agent}`;
    const running = this.#preparing.get(key);
    if (running) return running;
    const spec = agentSpec(agent);
    this.#prepared.set(key, { state: "installing", step: "Installing" });
    this.#ctx.events.emit(CHANGED, { sandboxId });
    const work = (async (): Promise<PrepareState> => {
      try {
        const response = await this.#ctx
          .sandbox(sandboxId)
          .companion.command(
            { command: "prepare", spec: spec.prepare as unknown as JsonObject },
            { timeoutMs: PREPARE_TIMEOUT_MS },
          );
        const status = (response.prepare ?? {}) as JsonObject;
        const state: PrepareState = response.ok
          ? { state: "ready", ...(status.cli_bin ? { cliBin: String(status.cli_bin) } : {}) }
          : {
              state: "failed",
              error: String(
                status.error ??
                  (response.error as JsonObject | undefined)?.message ??
                  "Preparing failed.",
              ),
              ...(status.step ? { step: String(status.step) } : {}),
            };
        this.#prepared.set(key, state);
        return state;
      } catch (error) {
        const state: PrepareState = {
          state: "failed",
          error: error instanceof Error ? error.message : String(error),
        };
        this.#prepared.set(key, state);
        return state;
      } finally {
        this.#preparing.delete(key);
        this.#ctx.events.emit(CHANGED, { sandboxId });
      }
    })();
    this.#preparing.set(key, work);
    return work;
  }

  /** Credentials and anything else other plugins give the agent, just before it starts. */
  async #beforeStart(sandboxId: string, agent: string): Promise<void> {
    const results = await this.#ctx.hooks.run("agent.beforeStart", { sandboxId, agent });
    const cancel = results.find((result) => result.cancel);
    if (cancel?.cancel) throw new AgentError(cancel.cancel);
    for (const result of results) {
      for (const file of result.files ?? []) {
        await this.#ctx
          .sandbox(sandboxId)
          .files.write(file.path, file.content, { mode: file.mode ?? 0o600 });
      }
    }
  }

  async start(sandboxId: string, input: StartConversationInput): Promise<ConversationSummary> {
    const spec = agentSpec(input.agent);
    const mode = input.mode || spec.defaultMode;
    if (!spec.modes.some((m) => m.id === mode))
      throw new AgentError(`${spec.name} has no ${mode} mode.`);
    const directory = input.directory || "/root";
    if (!directory.startsWith("/")) throw new AgentError("The directory must be an absolute path.");
    if (!input.prompt.trim()) throw new AgentError("Write a prompt first.");

    const prepared = await this.prepare(sandboxId, spec.id);
    if (prepared.state !== "ready")
      throw new AgentError(`${spec.name} isn't ready: ${prepared.error ?? "preparing failed"}`);
    await this.#beforeStart(sandboxId, spec.id);

    let label = sandboxId;
    try {
      label = (await this.#ctx.sandboxes.get(sandboxId)).name || sandboxId;
    } catch {
      // The id will do.
    }
    const id = newId("cnv");
    const conversation = this.store.create({
      id,
      sandboxId,
      sandboxLabel: label,
      agent: spec.id,
      title: input.prompt.trim().split("\n")[0]?.slice(0, 80) ?? "",
      directory,
      mode,
      ...(input.model ? { model: input.model } : {}),
      taskId: input.taskId ?? null,
    });
    try {
      const response = check(
        await this.#ctx.sandbox(sandboxId).companion.command(
          {
            command: "prompt",
            conversation: id,
            message: newId("msg"),
            prompt: input.prompt,
            agent: spec.id,
            directory,
            mode,
            ...(input.model ? { model: input.model } : {}),
            ...(input.instructions ? { instructions: input.instructions } : {}),
            ...(input.worktree ? { worktree: { branch: input.worktree.branch } } : {}),
          },
          { timeoutMs: COMMAND_TIMEOUT_MS },
        ),
      );
      this.#applyStatus(id, response);
    } catch (error) {
      this.store.delete(id);
      throw error;
    }
    this.follow(conversation.id);
    this.#ctx.events.emit(CHANGED, { sandboxId, conversation: id });
    return summary(this.store.get(id) as Conversation);
  }

  #conversation(id: string): Conversation {
    const conversation = this.store.get(id);
    if (!conversation) throw new AgentError(`There's no conversation ${id}.`);
    return conversation;
  }

  #live(id: string): Conversation {
    const conversation = this.#conversation(id);
    if (conversation.sandboxDeleted)
      throw new AgentError("Its sandbox was deleted; the conversation is kept to read.");
    return conversation;
  }

  #applyStatus(id: string, response: JsonObject): void {
    const status = response.conversation as JsonObject | undefined;
    const changes: Partial<Conversation> = {};
    if (status?.agent_session_id) changes.agentSessionId = String(status.agent_session_id);
    if (status?.mode) changes.mode = String(status.mode);
    if (typeof status?.model === "string" && status.model) changes.model = status.model;
    if (status?.title) changes.title = String(status.title);
    if (status?.state === "running" || status?.state === "waiting") changes.status = status.state;
    if (response.worktree) changes.worktree = response.worktree as JsonObject;
    this.store.update(id, changes);
  }

  async #command(
    id: string,
    request: JsonObject,
    timeoutMs = COMMAND_TIMEOUT_MS,
  ): Promise<JsonObject> {
    const conversation = this.#live(id);
    const response = check(
      await this.#ctx
        .sandbox(conversation.sandboxId)
        .companion.command({ ...request, conversation: id }, { timeoutMs }),
    );
    this.#applyStatus(id, response);
    this.#ctx.events.emit(CHANGED, { sandboxId: conversation.sandboxId, conversation: id });
    return response;
  }

  /**
   * Sends a prompt. While a turn runs it's queued, or with `steer` sent into
   * the running turn (queued when the agent can't take it).
   */
  async send(
    id: string,
    prompt: string,
    options: { queue?: boolean; steer?: boolean } = {},
  ): Promise<void> {
    if (!prompt.trim()) throw new AgentError("Write a prompt first.");
    const conversation = this.#live(id);
    if (conversation.status === "terminal") {
      throw new AgentError(
        "This conversation was continued in a terminal; close that terminal first.",
      );
    }
    await this.#beforeStart(conversation.sandboxId, conversation.agent);
    await this.#command(id, {
      command: "prompt",
      message: newId("msg"),
      prompt,
      agent: conversation.agent,
      directory: conversation.directory,
      ...(conversation.agentSessionId ? { agent_session_id: conversation.agentSessionId } : {}),
      queue: options.queue ?? true,
      ...(options.steer ? { steer: true } : {}),
    });
    this.follow(id);
  }

  async cancel(id: string): Promise<void> {
    await this.#command(id, { command: "cancel" });
  }

  async reply(
    id: string,
    answer: { request: string; option?: string; decline?: boolean; answers?: JsonObject },
  ): Promise<void> {
    await this.#command(id, {
      command: "reply",
      request: answer.request,
      ...(answer.option ? { option: answer.option } : {}),
      ...(answer.decline ? { decline: true } : {}),
      ...(answer.answers ? { answers: answer.answers } : {}),
    });
  }

  async setMode(id: string, mode: string): Promise<void> {
    const conversation = this.#live(id);
    if (!agentSpec(conversation.agent).modes.some((m) => m.id === mode)) {
      throw new AgentError(`${conversation.agent} has no ${mode} mode.`);
    }
    await this.#command(id, { command: "configure", mode });
    this.store.update(id, { mode });
  }

  /** Deletes the conversation in the sandbox (when it's still there) and here. */
  async delete(id: string): Promise<void> {
    const conversation = this.#conversation(id);
    this.#following.get(id)?.();
    this.#following.delete(id);
    if (!conversation.sandboxDeleted) {
      try {
        await this.#ctx
          .sandbox(conversation.sandboxId)
          .companion.command(
            { command: "delete", conversation: id },
            { timeoutMs: COMMAND_TIMEOUT_MS },
          );
      } catch (error) {
        this.#ctx.log.warn("deleting a conversation in its sandbox failed", {
          conversation: id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.store.delete(id);
    this.#ctx.events.emit(CHANGED, { sandboxId: conversation.sandboxId });
  }

  /**
   * Continues the conversation in the agent's own CLI, in a terminal session.
   * agentd closes the adapter first: one session can't be driven from two places.
   */
  async openInTerminal(
    id: string,
  ): Promise<{ sandboxId: string; sessionId: string; label: string }> {
    const conversation = this.#live(id);
    if (!conversation.agentSessionId) {
      throw new AgentError("The agent hasn't started its session yet; send a prompt first.");
    }
    const spec = agentSpec(conversation.agent);
    let cli = this.prepareState(conversation.sandboxId, spec.id).cliBin;
    if (!cli) cli = (await this.prepare(conversation.sandboxId, spec.id)).cliBin;
    if (!cli) throw new AgentError(`${spec.name} isn't installed in this sandbox.`);
    await this.#command(id, { command: "close" });
    await this.#beforeStart(conversation.sandboxId, spec.id);
    const sandbox = this.#ctx.sandbox(conversation.sandboxId);
    const sessions = await sandbox.sessions.list();
    const prefix = `agent-${spec.id}-`;
    const used = new Set(sessions.map((session) => session.name));
    let n = 1;
    while (used.has(`${prefix}${n}`)) n++;
    const directory = String(conversation.worktree?.path ?? conversation.directory);
    const session = await sandbox.sessions.create({
      name: `${prefix}${n}`,
      command: `exec ${spec.resume(cli, conversation.agentSessionId)}`,
      workDir: directory,
    });
    this.store.update(id, { status: "terminal" });
    this.#ctx.events.emit(CHANGED, { sandboxId: conversation.sandboxId, conversation: id });
    return {
      sandboxId: conversation.sandboxId,
      sessionId: session.id,
      label: `${spec.name} · ${conversation.title}`,
    };
  }

  /** Back to the chat after a terminal: the adapter resumes the session. */
  backToChat(id: string): void {
    const conversation = this.#live(id);
    if (conversation.status === "terminal") this.store.update(id, { status: "idle" });
    this.#ctx.events.emit(CHANGED, { sandboxId: conversation.sandboxId, conversation: id });
  }

  async get(id: string): Promise<ConversationSummary | null> {
    const conversation = this.store.get(id);
    return conversation ? summary(conversation) : null;
  }

  async list(filter: { sandboxId?: string; taskId?: string } = {}): Promise<ConversationSummary[]> {
    return this.store.list(filter).map(summary);
  }

  /** Stores a conversation's events as they come, until stopped. Safe to call again. */
  follow(id: string): void {
    if (this.#following.has(id)) return;
    const conversation = this.store.get(id);
    if (!conversation || conversation.sandboxDeleted) return;
    const stop = this.#ctx
      .sandbox(conversation.sandboxId)
      .companion.follow(id, conversation.eventsThrough, (events) => this.ingest(id, events));
    this.#following.set(id, stop);
  }

  /** Follows every conversation of a sandbox that may still change. */
  followSandbox(sandboxId: string): void {
    for (const conversation of this.store.list({ sandboxId })) {
      if (conversation.status !== "closed") this.follow(conversation.id);
    }
  }

  stopFollowingSandbox(sandboxId: string): void {
    for (const conversation of this.store.list({ sandboxId })) {
      this.#following.get(conversation.id)?.();
      this.#following.delete(conversation.id);
    }
  }

  /** Stores events from the sandbox and moves the conversation's state on. */
  ingest(id: string, events: AgentEvent[]): void {
    const fresh = this.store.append(id, events);
    if (fresh.length === 0) return;
    const conversation = this.store.get(id);
    if (!conversation) return;
    const changes: Partial<Conversation> = {};
    const status: ConversationStatus =
      conversation.status === "terminal" ? "terminal" : nextStatus(conversation.status, fresh);
    if (status !== conversation.status) changes.status = status;
    for (const event of fresh) {
      if (event.type === "title" && event.title) changes.title = String(event.title);
      if (event.type === "mode" && event.mode) changes.mode = String(event.mode);
    }
    this.store.update(id, changes);
    this.#ctx.events.emit(CHANGED, { sandboxId: conversation.sandboxId, conversation: id });
    for (const event of fresh) {
      if (event.type !== "finished") continue;
      const chunks = this.store.chunks(id);
      void this.#ctx.hooks
        .run("turn.finished", {
          sandboxId: conversation.sandboxId,
          conversationId: id,
          stopReason: String(event.stop_reason ?? "end_turn"),
          text: turnText(chunks, event.turn ?? 0),
        })
        .catch(() => {});
    }
  }

  /** The sandbox is gone: keep its conversations to read, and stop following them. */
  sandboxDeleted(sandboxId: string): void {
    this.stopFollowingSandbox(sandboxId);
    this.store.markSandboxDeleted(sandboxId);
    this.#ctx.events.emit(CHANGED, { sandboxId });
  }
}
