import {
  type CredentialsService,
  definePlugin,
  defineView,
  type PluginContext,
  view,
} from "@lewdev/plugin-api";

import { AGENTS, connection, providers, pull } from "./client.js";
import { dueForRefresh, forgetSandbox, syncRecords, syncSandbox } from "./sync.js";

const REFRESH_CHECK_MS = 5 * 60_000;
const REFRESH_AHEAD_MS = 15 * 60_000;

async function enabledAgents(ctx: PluginContext): Promise<string[]> {
  const settings = await ctx.settings.get();
  const raw = typeof settings.agents === "string" ? settings.agents : "claude-code,codex";
  const known = new Set<string>(AGENTS.map((agent) => agent.id));
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => known.has(entry));
}

function summary(result: {
  synced: string[];
  skipped: { agent: string; reason: string }[];
}): string {
  const parts: string[] = [];
  if (result.synced.length > 0) parts.push(`Wrote logins for ${result.synced.join(", ")}.`);
  for (const skip of result.skipped) parts.push(`${skip.agent}: ${skip.reason}`);
  return parts.join(" ") || "Nothing to sync.";
}

let refreshTimer: ReturnType<typeof setInterval> | null = null;

export default definePlugin({
  settings: {
    url: {
      type: "url",
      label: "agent-auth URL",
      help: "Your agent-auth server, e.g. https://agent-auth.example.com.",
    },
    token: {
      type: "secret",
      label: "Profile token",
      help: "An aap_… profile token from agent-auth.",
    },
    profileId: {
      type: "string",
      label: "Profile id",
      help: "Only needed with an admin token.",
    },
    agents: {
      type: "string",
      label: "Agents",
      default: "claude-code,codex",
      help: "Comma-separated: claude-code, codex, opencode, cursor, grok.",
    },
    autoSync: {
      type: "boolean",
      label: "Write logins into new sandboxes",
      default: true,
    },
  },

  services: {
    credentials: (ctx): CredentialsService => ({
      async configured() {
        return typeof (await connection(ctx)) !== "string";
      },
      async pull(agent, options) {
        const conn = await connection(ctx);
        if (typeof conn === "string") throw new Error(conn);
        const pulled = await pull(ctx, conn, agent, options?.home ?? "/root");
        return {
          files: pulled.files.map((file) => ({
            path: file.path,
            content: file.value,
            mode: Number.parseInt(file.mode, 8) || 0o600,
            ...(file.merge === "json" ? { merge: true } : {}),
          })),
          env: Object.fromEntries(pulled.env.map((entry) => [entry.name, entry.value])),
          ...(pulled.refresh_by ? { refreshBy: pulled.refresh_by } : {}),
        };
      },
      async sync(sandboxId, agents) {
        const list = agents ?? (await enabledAgents(ctx));
        const result = await syncSandbox(ctx, sandboxId, list);
        if (result.synced.length === 0 && result.skipped.length > 0) {
          throw new Error(summary(result));
        }
        return { agents: result.synced };
      },
    }),
  },

  views: [
    defineView<null>({
      id: "logins",
      title: "Agent logins",
      placement: "sandbox-tab",
      order: 30,
      watch: ["agent-auth.synced", "agent-auth.settings.changed"],
      render: async (ctx, _state, params) => {
        const conn = await connection(ctx);
        if (typeof conn === "string") {
          return view.message({
            title: "agent-auth isn't set up",
            body: `${conn} Open Plugins → Agent logins → Settings.`,
            tone: "warn",
            actions: [{ id: "settings", title: "Open settings", shortcut: "s" }],
          });
        }
        const sandboxId = String(params.sandboxId);
        const record = (await syncRecords(ctx))[sandboxId];
        const enabled = await enabledAgents(ctx);
        return view.list({
          title: "Agent logins",
          note: `From ${conn.url}. Logins go to ~/.claude, ~/.codex and /run/lewdev/env in the sandbox.`,
          columns: [
            { title: "Agent", width: 16 },
            { title: "Account", width: 28 },
            { title: "Written", width: 22 },
          ],
          items: AGENTS.filter(
            (agent) => enabled.includes(agent.id) || record?.agents[agent.id],
          ).map((agent) => {
            const entry = record?.agents[agent.id];
            return {
              id: agent.id,
              title: agent.name,
              cells: [
                entry?.account ?? "—",
                entry ? new Date(entry.syncedAt).toLocaleString() : "not yet",
              ],
              badges: entry?.refreshBy
                ? [
                    {
                      text: `refresh by ${new Date(entry.refreshBy).toLocaleTimeString()}`,
                      tone: "muted" as const,
                    },
                  ]
                : [],
              actions: [
                { id: "sync-one", title: `Write ${agent.name} login`, args: { agent: agent.id } },
              ],
            };
          }),
          actions: [{ id: "sync-all", title: "Write all logins", shortcut: "w", style: "primary" }],
        });
      },
      onAction: {
        settings: () => ({ navigate: { view: "lewdev:settings", params: { id: "agent-auth" } } }),
        "sync-one": async (ctx, _state, args, params) => {
          const result = await syncSandbox(ctx, String(params.sandboxId), [String(args.agent)]);
          return {
            toast: { message: summary(result), tone: result.skipped.length ? "warn" : "ok" },
          };
        },
        "sync-all": async (ctx, _state, _args, params) => {
          const result = await syncSandbox(ctx, String(params.sandboxId), await enabledAgents(ctx));
          return {
            toast: { message: summary(result), tone: result.skipped.length ? "warn" : "ok" },
          };
        },
      },
    }),
  ],

  actions: [
    {
      id: "sync",
      title: "Write agent logins",
      description: "Pull logins from agent-auth and write them into this sandbox.",
      scope: "sandbox",
      async run(ctx, _args, params) {
        const result = await syncSandbox(ctx, String(params.sandboxId), await enabledAgents(ctx));
        return { toast: { message: summary(result), tone: result.skipped.length ? "warn" : "ok" } };
      },
    },
  ],

  commands: [
    {
      name: "sync",
      summary: "Write agent logins into a sandbox",
      usage: "lewdev agent-auth sync <sandbox-id> [agent…]",
      async run(ctx, argv, io) {
        const [sandboxId, ...agents] = argv;
        if (!sandboxId) {
          io.stderr("Usage: lewdev agent-auth sync <sandbox-id> [agent…]\n");
          return 1;
        }
        const result = await syncSandbox(
          ctx,
          sandboxId,
          agents.length ? agents : await enabledAgents(ctx),
        );
        for (const agent of result.synced) io.stdout(`${agent}: written\n`);
        for (const skip of result.skipped) io.stderr(`${skip.agent}: ${skip.reason}\n`);
        return result.synced.length > 0 || result.skipped.length === 0 ? 0 : 1;
      },
    },
    {
      name: "status",
      summary: "Check the connection to agent-auth",
      async run(ctx, _argv, io) {
        const conn = await connection(ctx);
        if (typeof conn === "string") {
          io.stderr(`${conn}\n`);
          return 1;
        }
        const ids = await providers(ctx, conn);
        io.stdout(`Connected to ${conn.url}. Providers: ${ids.join(", ") || "none"}.\n`);
        return 0;
      },
    },
  ],

  hooks: {
    "sandbox.created": async (ctx, { sandboxId }) => {
      const settings = await ctx.settings.get();
      if (settings.autoSync === false || typeof (await connection(ctx)) === "string")
        return undefined;
      const result = await syncSandbox(ctx, sandboxId, await enabledAgents(ctx));
      if (result.synced.length > 0) ctx.ui.toast(summary(result), "ok");
      return undefined;
    },
    "sandbox.deleted": async (ctx, { sandboxId }) => {
      await forgetSandbox(ctx, sandboxId);
      return undefined;
    },
    "agent.beforeStart": async (ctx, { sandboxId, agent }) => {
      if (typeof (await connection(ctx)) === "string") return undefined;
      await syncSandbox(ctx, sandboxId, [agent]);
      return undefined;
    },
  },

  activate(ctx) {
    // Keep short-lived logins (ChatGPT's) fresh while lewdev runs.
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      void (async () => {
        const due = dueForRefresh(await syncRecords(ctx), Date.now(), REFRESH_AHEAD_MS);
        for (const { sandboxId, agent } of due) {
          try {
            await syncSandbox(ctx, sandboxId, [agent]);
          } catch (error) {
            ctx.log.warn("refresh failed", {
              sandboxId,
              agent,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      })();
    }, REFRESH_CHECK_MS);
    refreshTimer.unref?.();
  },

  deactivate() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = null;
  },
});
