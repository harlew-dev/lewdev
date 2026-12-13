import type { Json, JsonObject } from "./views.js";

/**
 * Service interfaces plugins provide to each other through
 * `ctx.services.get(name)`. Each is published here so both sides agree.
 */

export interface PulledCredentials {
  files: { path: string; content: string; mode?: number; merge?: boolean }[];
  env: Record<string, string>;
  /** ISO time to pull again by, when the login needs refreshing. */
  refreshBy?: string;
}

/** `credentials`, provided by agent-auth. */
export interface CredentialsService {
  configured(): Promise<boolean>;
  pull(agent: string, options?: { home?: string }): Promise<PulledCredentials>;
  /** Pulls and writes files and env into the sandbox. */
  sync(sandboxId: string, agents?: string[]): Promise<{ agents: string[] }>;
}

export interface ConversationSummary {
  id: string;
  sandboxId: string;
  agent: string;
  title: string;
  status: string;
  taskId?: string;
  updatedAt: string;
}

export interface StartConversationInput {
  agent: string;
  prompt: string;
  directory?: string;
  mode?: string;
  model?: string;
  taskId?: string;
  instructions?: string;
  worktree?: { branch: string };
}

/** `agents`, provided by coding-agents. */
export interface AgentsService {
  agents(): { id: string; name: string }[];
  start(sandboxId: string, input: StartConversationInput): Promise<ConversationSummary>;
  send(
    conversationId: string,
    prompt: string,
    options?: { queue?: boolean; steer?: boolean },
  ): Promise<void>;
  get(conversationId: string): Promise<ConversationSummary | null>;
  list(filter?: { sandboxId?: string; taskId?: string }): Promise<ConversationSummary[]>;
  cancel(conversationId: string): Promise<void>;
}

export interface TaskSummary {
  id: string;
  key: string;
  title: string;
  status: string;
  tags: string[];
  projectKey?: string;
  sandboxId?: string;
  conversationId?: string;
}

/** `tasks`, provided by tasks. */
export interface TasksService {
  get(idOrKey: string): Promise<TaskSummary | null>;
  update(idOrKey: string, changes: JsonObject, actor?: Json): Promise<TaskSummary>;
  comment(idOrKey: string, body: string, actor?: Json): Promise<void>;
}

/** `git`, provided by git. */
export interface GitService {
  status(sandboxId: string, directory: string): Promise<{ branch: string; changed: number }>;
  diff(sandboxId: string, directory: string): Promise<{ path: string; patch: string }[]>;
}
