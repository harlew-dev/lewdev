import type { PluginContext } from "@lewdev/plugin-api";

export const AGENTS = [
  { id: "claude-code", name: "Claude Code" },
  { id: "codex", name: "Codex" },
  { id: "opencode", name: "OpenCode" },
  { id: "cursor", name: "Cursor" },
  { id: "grok", name: "Grok" },
] as const;

export interface PulledFile {
  path: string;
  mode: string;
  value: string;
  if_missing?: boolean;
  merge?: string | null;
}

export interface PullResponse {
  profile_id: string;
  provider: string;
  method: string;
  account: string | null;
  encryption: string;
  files: PulledFile[];
  env: { name: string; value: string }[];
  refresh_by: string | null;
}

export class AgentAuthError extends Error {
  override name = "AgentAuthError";
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface Connection {
  url: string;
  token: string;
  profileId: string | null;
}

/** The configured server and token, or a message saying what's missing. */
export async function connection(ctx: PluginContext): Promise<Connection | string> {
  const settings = await ctx.settings.get();
  const url = typeof settings.url === "string" ? settings.url.trim().replace(/\/+$/, "") : "";
  const token = await ctx.secrets.get("token");
  if (!url) return "Set agent-auth's URL in the plugin's settings.";
  if (!token) return "Set a profile token in the plugin's settings.";
  const profileId =
    typeof settings.profileId === "string" && settings.profileId.trim() !== ""
      ? settings.profileId.trim()
      : null;
  return { url, token, profileId };
}

async function call<T>(
  ctx: PluginContext,
  conn: Connection,
  path: string,
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await ctx.fetch(`${conn.url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${conn.token}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new AgentAuthError(
      `agent-auth at ${conn.url} can't be reached: ${error instanceof Error ? error.message : String(error)}`,
      "unreachable",
      0,
    );
  }
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON; reported below.
  }
  if (!response.ok) {
    const error = (parsed as { error?: { code?: string; message?: string } } | null)?.error;
    const code = error?.code ?? `http_${response.status}`;
    const messages: Record<string, string> = {
      not_found: "agent-auth has no login stored for this agent.",
      credential_ended: "This login ended; sign in again in agent-auth.",
      unauthorized: "agent-auth refused the profile token.",
    };
    throw new AgentAuthError(
      messages[code] ?? error?.message ?? `agent-auth answered ${response.status}.`,
      code,
      response.status,
    );
  }
  return parsed as T;
}

export async function pull(
  ctx: PluginContext,
  conn: Connection,
  provider: string,
  home: string,
): Promise<PullResponse> {
  const result = await call<PullResponse>(ctx, conn, "/v1/pull", {
    provider,
    home,
    ...(conn.profileId ? { profile_id: conn.profileId } : {}),
  });
  if (result.encryption !== "none") {
    throw new AgentAuthError(
      "This agent-auth profile seals its logins (profile_keys); lewdev can't open sealed logins yet.",
      "sealed",
      200,
    );
  }
  return result;
}

export async function providers(ctx: PluginContext, conn: Connection): Promise<string[]> {
  const result = await call<{ data?: { id: string }[] }>(ctx, conn, "/v1/providers");
  return (result.data ?? []).map((entry) => entry.id);
}
