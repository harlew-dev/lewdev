import {
  type Action,
  type Badge,
  definePlugin,
  defineView,
  type FormField,
  type JsonObject,
  type ListItem,
  type PluginContext,
  type TranscriptEntry,
  type View,
} from "@lewdev/plugin-api";

import { AgentError, CHANGED, Engine, type PrepareState } from "./engine.js";
import { AGENTS, agentSpec } from "./specs.js";
import type { Conversation, ConversationStatus } from "./store.js";
import { transcriptEntries } from "./transcript.js";

/** One engine per profile: its storage directory. */
const engines = new Map<string, Engine>();

export function engineFor(ctx: PluginContext): Engine {
  let engine = engines.get(ctx.storage.dir);
  if (!engine) {
    engine = new Engine(ctx);
    engines.set(ctx.storage.dir, engine);
  }
  return engine;
}

const STATUS_BADGE: Record<ConversationStatus, Badge> = {
  idle: { text: "idle" },
  running: { text: "running", tone: "running" },
  waiting: { text: "needs you", tone: "warn" },
  interrupted: { text: "interrupted", tone: "warn" },
  closed: { text: "closed" },
  terminal: { text: "in a terminal", tone: "running" },
};

const PREPARE_BADGE: Record<PrepareState["state"], Badge> = {
  missing: { text: "not checked" },
  installing: { text: "installing…", tone: "running" },
  ready: { text: "ready", tone: "ok" },
  failed: { text: "failed", tone: "error" },
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ago(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

function agentName(id: string): string {
  return AGENTS.find((agent) => agent.id === id)?.name ?? id;
}

function conversationItem(conversation: Conversation, withSandbox: boolean): ListItem {
  const badges: Badge[] = [STATUS_BADGE[conversation.status] ?? { text: conversation.status }];
  if (conversation.sandboxDeleted) badges.push({ text: "sandbox deleted", tone: "warn" });
  if (conversation.taskId) badges.push({ text: conversation.taskId });
  return {
    id: conversation.id,
    title: conversation.title || "Untitled",
    subtitle: `${agentName(conversation.agent)} · ${conversation.directory}`,
    cells: [
      ...(withSandbox ? [conversation.sandboxLabel] : []),
      agentName(conversation.agent),
      ago(conversation.updatedAt),
    ],
    badges,
    actions: [
      { id: "open", title: "Open", args: { conversation: conversation.id } },
      {
        id: "delete",
        title: "Delete",
        shortcut: "x",
        style: "destructive",
        args: { conversation: conversation.id },
        confirm: {
          title: "Delete this conversation?",
          body: "Its history is removed from this machine and from the sandbox. Commits and files the agent made stay.",
          confirmLabel: "Delete",
        },
      },
    ],
  };
}

const conversationActions = {
  open: (_ctx: PluginContext, _state: unknown, args: JsonObject) => ({
    navigate: { view: "conversation", params: { conversation: String(args.conversation) } },
  }),
  delete: async (ctx: PluginContext, _state: unknown, args: JsonObject) => {
    await engineFor(ctx).delete(String(args.conversation));
    return { toast: { message: "Conversation deleted.", tone: "ok" as const } };
  },
};

const sandboxTab = defineView({
  id: "agents",
  title: "Agents",
  placement: "sandbox-tab",
  order: 30,
  watch: [CHANGED],
  render: (ctx, _state, params) => {
    const sandboxId = String(params.sandboxId);
    const engine = engineFor(ctx);
    engine.followSandbox(sandboxId);
    const conversations = engine.store.list({ sandboxId });
    return {
      type: "list",
      title: "Coding agents",
      columns: [
        { title: "Conversation" },
        { title: "Agent", width: 14 },
        { title: "Updated", width: 10 },
      ],
      sections: [
        {
          title: "Conversations",
          items: conversations.map((conversation) => conversationItem(conversation, false)),
        },
        {
          title: "Agents in this sandbox",
          items: AGENTS.map((agent) => {
            const prepared = engine.prepareState(sandboxId, agent.id);
            return {
              id: `agent-${agent.id}`,
              title: agent.name,
              subtitle:
                prepared.error ??
                "Node.js, the CLI and its ACP adapter, installed when first needed.",
              cells: ["", ""],
              badges: [PREPARE_BADGE[prepared.state]],
              tone: prepared.state === "failed" ? "error" : undefined,
              actions: [
                { id: "new", title: `New ${agent.name} conversation`, args: { agent: agent.id } },
                {
                  id: "prepare",
                  title: "Prepare",
                  shortcut: "p",
                  args: { agent: agent.id },
                  disabled: prepared.state === "installing",
                },
              ],
            } satisfies ListItem;
          }),
        },
      ],
      empty: "No conversations yet.",
      actions: [{ id: "new", title: "New conversation", shortcut: "n", style: "primary" }],
      note: "Conversations are kept on this machine, so they stay readable when the sandbox stops.",
    };
  },
  onAction: {
    ...conversationActions,
    new: (_ctx, _state, args, params) => ({
      navigate: {
        view: "new",
        params: {
          sandboxId: params.sandboxId,
          ...(args.agent ? { agent: String(args.agent) } : {}),
        },
      },
    }),
    prepare: (ctx, _state, args, params) => {
      const engine = engineFor(ctx);
      const agent = String(args.agent);
      void engine.prepare(String(params.sandboxId), agent).then((state) => {
        ctx.ui.toast(
          state.state === "ready"
            ? `${agentName(agent)} is ready.`
            : `${agentName(agent)}: ${state.error ?? "failed"}`,
          state.state === "ready" ? "ok" : "error",
        );
      });
      return { toast: { message: `Preparing ${agentName(agent)}…` } };
    },
  },
});

const MODE_OPTIONS = [
  { value: "", label: "The agent's default" },
  ...[
    ...new Map(
      AGENTS.flatMap((agent) => agent.modes.map((mode) => [mode.id, mode.label] as const)),
    ).entries(),
  ].map(([value, label]) => ({ value, label })),
];

const newConversation = defineView({
  id: "new",
  title: "New conversation",
  placement: "page",
  initialState: { error: "" },
  render: (_ctx, state, params) => ({
    type: "form",
    title: `New conversation${params.sandboxLabel ? ` in ${params.sandboxLabel}` : ""}`,
    fields: [
      {
        id: "agent",
        label: "Agent",
        kind: "select",
        options: AGENTS.map((agent) => ({ value: agent.id, label: agent.name })),
        value: String(params.agent ?? "claude-code"),
      },
      {
        id: "prompt",
        label: "Prompt",
        kind: "multiline",
        required: true,
        value: String(params.prompt ?? ""),
        placeholder: "What should the agent do?",
      },
      {
        id: "directory",
        label: "Directory",
        kind: "text",
        value: String(params.directory ?? "/root"),
      },
      { id: "mode", label: "Mode", kind: "select", options: MODE_OPTIONS, value: "" },
      {
        id: "branch",
        label: "Worktree branch",
        kind: "text",
        help: "Optional: work in a new git worktree on this branch, so the directory's checkout is left alone.",
        value: "",
      },
    ],
    submit: { id: "start", title: "Start", style: "primary" },
    ...(state.error ? { error: state.error } : {}),
  }),
  onAction: {
    start: async (ctx, _state, args, params) => {
      const values = (args.values ?? {}) as Record<string, string>;
      try {
        const started = await engineFor(ctx).start(String(params.sandboxId), {
          agent: values.agent || "claude-code",
          prompt: values.prompt ?? "",
          directory: values.directory || "/root",
          ...(values.mode ? { mode: values.mode } : {}),
          ...(values.branch ? { worktree: { branch: values.branch } } : {}),
          ...(params.taskId ? { taskId: String(params.taskId) } : {}),
          ...(params.instructions ? { instructions: String(params.instructions) } : {}),
        });
        return { navigate: { view: "conversation", params: { conversation: started.id } } };
      } catch (error) {
        return { state: { error: message(error) } };
      }
    },
  },
});

const transcript = defineView({
  id: "conversation",
  title: "Conversation",
  placement: "page",
  watch: [CHANGED],
  render: (ctx, _state, params): View => {
    const engine = engineFor(ctx);
    const id = String(params.conversation);
    const conversation = engine.store.get(id);
    if (!conversation)
      return { type: "message", title: "This conversation is gone.", tone: "warn" };
    engine.follow(id);
    const entries: TranscriptEntry[] = transcriptEntries(engine.store.chunks(id));
    if (conversation.status === "terminal") {
      entries.push({
        kind: "notice",
        id: "terminal",
        text: "Continued in a terminal. Turns taken there aren't stored here. Use Back to chat when you're done.",
        tone: "running",
      });
    }
    const live = !conversation.sandboxDeleted;
    const running = conversation.status === "running" || conversation.status === "waiting";
    const actions: Action[] = [];
    if (live && running) actions.push({ id: "cancel", title: "Cancel turn", shortcut: "c" });
    if (live && conversation.status !== "terminal") {
      actions.push({ id: "terminal", title: "Open in terminal", shortcut: "t" });
      actions.push({ id: "mode", title: `Mode: ${conversation.mode}`, shortcut: "m" });
    }
    if (live && conversation.status === "terminal")
      actions.push({ id: "chat", title: "Back to chat", shortcut: "b" });
    actions.push({
      id: "delete",
      title: "Delete",
      shortcut: "x",
      style: "destructive",
      args: { conversation: id },
      confirm: {
        title: "Delete this conversation?",
        body: "Its history is removed from this machine and from the sandbox.",
        confirmLabel: "Delete",
      },
    });
    return {
      type: "transcript",
      title: `${conversation.title || "Untitled"} · ${agentName(conversation.agent)} · ${conversation.sandboxLabel}`,
      status: STATUS_BADGE[conversation.status],
      entries,
      ...(live && conversation.status !== "terminal"
        ? {
            prompt: {
              placeholder: running ? "Queue a prompt for after this turn…" : "Send a prompt…",
              action: { id: "send", title: "Send" },
            },
          }
        : {}),
      actions,
    };
  },
  onAction: {
    send: async (ctx, _state, args, params) => {
      await engineFor(ctx).send(String(params.conversation), String(args.text ?? ""), {
        queue: true,
        ...(args.steer ? { steer: true } : {}),
      });
      return undefined;
    },
    cancel: async (ctx, _state, _args, params) => {
      await engineFor(ctx).cancel(String(params.conversation));
      return undefined;
    },
    reply: async (ctx, _state, args, params) => {
      await engineFor(ctx).reply(String(params.conversation), {
        request: String(args.request),
        ...(args.option ? { option: String(args.option) } : {}),
        ...(args.decline ? { decline: true } : {}),
      });
      return undefined;
    },
    answer: (_ctx, _state, args, params) => ({
      navigate: {
        view: "answer",
        params: { conversation: params.conversation, request: String(args.request) },
      },
    }),
    mode: (_ctx, _state, _args, params) => ({
      navigate: { view: "mode", params: { conversation: params.conversation } },
    }),
    terminal: async (ctx, _state, _args, params) => {
      const target = await engineFor(ctx).openInTerminal(String(params.conversation));
      return { terminal: target };
    },
    chat: (ctx, _state, _args, params) => {
      engineFor(ctx).backToChat(String(params.conversation));
      return undefined;
    },
    delete: async (ctx, _state, args) => {
      await engineFor(ctx).delete(String(args.conversation));
      return { back: true, toast: { message: "Conversation deleted.", tone: "ok" } };
    },
  },
});

/** A question's form, from the JSON Schema the agent sent. */
export function questionFields(schema: unknown): FormField[] {
  const properties = ((schema as JsonObject | null)?.properties ?? {}) as Record<
    string,
    JsonObject
  >;
  const required = new Set(((schema as JsonObject | null)?.required as string[] | undefined) ?? []);
  return Object.entries(properties).map(([id, property]): FormField => {
    const label = String(property.title ?? id);
    const help = property.description ? String(property.description) : undefined;
    const base = {
      id,
      label,
      ...(help ? { help } : {}),
      ...(required.has(id) ? { required: true } : {}),
    };
    if (property.type === "boolean")
      return { ...base, kind: "boolean", value: property.default === true };
    if (Array.isArray(property.enum)) {
      return {
        ...base,
        kind: "select",
        options: property.enum.map((value) => ({ value: String(value), label: String(value) })),
        ...(property.default !== undefined ? { value: String(property.default) } : {}),
      };
    }
    return {
      ...base,
      kind: "text",
      value: property.default !== undefined ? String(property.default) : "",
    };
  });
}

const answer = defineView({
  id: "answer",
  title: "Answer the agent",
  placement: "page",
  initialState: { error: "" },
  render: (ctx, state, params): View => {
    const chunk = engineFor(ctx)
      .store.chunks(String(params.conversation))
      .find((entry) => entry.type === "question" && entry.data.request === params.request);
    if (!chunk) return { type: "message", title: "That question is gone.", tone: "warn" };
    const fields = questionFields(chunk.data.schema);
    return {
      type: "form",
      title: String(chunk.data.text ?? "The agent has a question"),
      fields: fields.length
        ? fields
        : [{ id: "answer", label: "Answer", kind: "multiline", required: true }],
      submit: { id: "submit", title: "Answer", style: "primary" },
      ...(state.error ? { error: state.error } : {}),
    };
  },
  onAction: {
    submit: async (ctx, _state, args, params) => {
      const values = (args.values ?? {}) as JsonObject;
      const chunk = engineFor(ctx)
        .store.chunks(String(params.conversation))
        .find((entry) => entry.type === "question" && entry.data.request === params.request);
      const properties = ((chunk?.data.schema as JsonObject | undefined)?.properties ??
        {}) as Record<string, JsonObject>;
      const answers: JsonObject = {};
      for (const [key, value] of Object.entries(values)) {
        const type = properties[key]?.type;
        answers[key] =
          (type === "number" || type === "integer") && value !== "" ? Number(value) : value;
      }
      try {
        await engineFor(ctx).reply(String(params.conversation), {
          request: String(params.request),
          answers,
        });
        return { back: true };
      } catch (error) {
        return { state: { error: message(error) } };
      }
    },
  },
});

const modeForm = defineView({
  id: "mode",
  title: "Mode",
  placement: "page",
  render: (ctx, _state, params): View => {
    const conversation = engineFor(ctx).store.get(String(params.conversation));
    if (!conversation)
      return { type: "message", title: "This conversation is gone.", tone: "warn" };
    const spec = agentSpec(conversation.agent);
    return {
      type: "form",
      title: `${spec.name}'s mode`,
      fields: [
        {
          id: "mode",
          label: "Mode",
          kind: "select",
          options: spec.modes.map((mode) => ({ value: mode.id, label: mode.label })),
          value: conversation.mode,
        },
      ],
      submit: { id: "save", title: "Save", style: "primary" },
    };
  },
  onAction: {
    save: async (ctx, _state, args, params) => {
      const values = (args.values ?? {}) as Record<string, string>;
      await engineFor(ctx).setMode(String(params.conversation), values.mode ?? "");
      return { back: true };
    },
  },
});

const everything = defineView({
  id: "all",
  title: "Agents",
  placement: "home-tab",
  order: 30,
  watch: [CHANGED],
  render: (ctx, _state, params) => {
    const search = typeof params.search === "string" ? params.search : "";
    const conversations = engineFor(ctx).store.list(search ? { search } : {});
    const waiting = conversations.filter((c) => c.status === "waiting");
    const rest = conversations.filter((c) => c.status !== "waiting");
    return {
      type: "list",
      title: search ? `Conversations mentioning "${search}"` : "Conversations",
      columns: [
        { title: "Conversation" },
        { title: "Sandbox", width: 16 },
        { title: "Agent", width: 14 },
        { title: "Updated", width: 10 },
      ],
      sections: [
        ...(waiting.length
          ? [{ title: "Waiting for you", items: waiting.map((c) => conversationItem(c, true)) }]
          : []),
        {
          title: waiting.length ? "Others" : "All",
          items: rest.map((c) => conversationItem(c, true)),
        },
      ],
      empty: "No conversations yet. Start one from a sandbox's Agents tab.",
      filterPlaceholder: "Filter by title",
      actions: [{ id: "search", title: "Search text", shortcut: "/" }],
    };
  },
  onAction: {
    ...conversationActions,
    search: () => ({ navigate: { view: "search" } }),
  },
});

const searchForm = defineView({
  id: "search",
  title: "Search conversations",
  placement: "page",
  render: () => ({
    type: "form",
    title: "Search conversations",
    fields: [
      {
        id: "query",
        label: "Text",
        kind: "text",
        required: true,
        placeholder: "Words from a prompt or an answer",
      },
    ],
    submit: { id: "go", title: "Search", style: "primary" },
  }),
  onAction: {
    go: (_ctx, _state, args) => ({
      navigate: {
        view: "results",
        params: { search: String((args.values as JsonObject | undefined)?.query ?? "") },
      },
    }),
  },
});

const results = defineView({
  id: "results",
  title: (params) => `Search: ${String(params.search ?? "")}`,
  placement: "page",
  watch: [CHANGED],
  render: everything.render as never,
  onAction: { ...conversationActions },
});

function flag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  argv.splice(index, 2);
  return value;
}

function entryText(entry: TranscriptEntry): string {
  switch (entry.kind) {
    case "user":
      return `> ${entry.text.replace(/\n/g, "\n> ")}`;
    case "agent":
      return entry.text;
    case "reasoning":
      return `(thinking) ${entry.text.slice(0, 200)}${entry.text.length > 200 ? "…" : ""}`;
    case "tool":
      return `[${entry.status}] ${entry.title}`;
    case "plan":
      return entry.entries
        .map((item) => `- [${item.status === "completed" ? "x" : " "}] ${item.content}`)
        .join("\n");
    case "approval":
      return `? ${entry.title}${entry.answer ? ` → ${entry.answer}` : " (waiting: answer it in lewdev)"}`;
    case "question":
      return `? ${entry.text}${entry.answer ? ` → ${entry.answer}` : " (waiting: answer it in lewdev)"}`;
    case "notice":
      return `-- ${entry.text}`;
  }
}

export default definePlugin({
  views: [
    sandboxTab,
    newConversation,
    transcript,
    answer,
    modeForm,
    everything,
    searchForm,
    results,
  ],
  services: { agents: (ctx) => engineFor(ctx) },
  actions: [
    {
      id: "new-conversation",
      title: "New agent conversation",
      scope: "sandbox",
      run: async (_ctx, _args, params) => ({
        navigate: { view: "new", params: { sandboxId: params.sandboxId } },
      }),
    },
  ],
  commands: [
    {
      name: "ls",
      summary: "List conversations",
      usage: "ls [--sandbox <id>] [--search <text>]",
      run: async (ctx, argv, io) => {
        const sandboxId = flag(argv, "--sandbox");
        const search = flag(argv, "--search");
        const conversations = engineFor(ctx).store.list({
          ...(sandboxId ? { sandboxId } : {}),
          ...(search ? { search } : {}),
        });
        if (conversations.length === 0) io.stdout("No conversations.\n");
        for (const c of conversations) {
          io.stdout(
            `${c.id}  ${c.status.padEnd(11)} ${c.agent.padEnd(11)} ${c.sandboxLabel.padEnd(16)} ${c.title}\n`,
          );
        }
        return 0;
      },
    },
    {
      name: "new",
      summary: "Start a conversation",
      usage:
        "new <sandbox> --agent <claude-code|codex|opencode> [--dir <path>] [--mode <mode>] [--branch <b>] <prompt…>",
      run: async (ctx, argv, io) => {
        const agent = flag(argv, "--agent") ?? "claude-code";
        const directory = flag(argv, "--dir");
        const mode = flag(argv, "--mode");
        const branch = flag(argv, "--branch");
        const [sandboxId, ...words] = argv;
        if (!sandboxId || words.length === 0) {
          io.stderr("Usage: new <sandbox> --agent <agent> <prompt…>\n");
          return 2;
        }
        io.stderr(`Preparing ${agentName(agent)} (the first time takes a minute)…\n`);
        const started = await engineFor(ctx).start(sandboxId, {
          agent,
          prompt: words.join(" "),
          ...(directory ? { directory } : {}),
          ...(mode ? { mode } : {}),
          ...(branch ? { worktree: { branch } } : {}),
        });
        io.stdout(`${started.id}\n`);
        return 0;
      },
    },
    {
      name: "show",
      summary: "Print a conversation",
      usage: "show <conversation> [--follow]",
      run: async (ctx, argv, io) => {
        const followIndex = argv.indexOf("--follow");
        const following = followIndex !== -1;
        if (following) argv.splice(followIndex, 1);
        const id = argv[0];
        if (!id) {
          io.stderr("Usage: show <conversation> [--follow]\n");
          return 2;
        }
        const engine = engineFor(ctx);
        if (!engine.store.get(id)) {
          io.stderr(`There's no conversation ${id}.\n`);
          return 1;
        }
        const printed = new Map<string, string>();
        const print = () => {
          for (const entry of transcriptEntries(engine.store.chunks(id))) {
            const text = entryText(entry);
            if (printed.get(entry.id) === text) continue;
            printed.set(entry.id, text);
            io.stdout(`${text}\n\n`);
          }
        };
        print();
        if (!following) return 0;
        engine.follow(id);
        await new Promise<void>((resolve) => {
          let settled = false;
          const stop = ctx.events.on(CHANGED, () => {
            print();
            const status = engine.store.get(id)?.status;
            if (!settled && status !== "running" && status !== "waiting") {
              settled = true;
              stop();
              resolve();
            }
          });
          process.once("SIGINT", () => {
            stop();
            resolve();
          });
        });
        return 0;
      },
    },
    {
      name: "send",
      summary: "Send a prompt (queued while a turn runs)",
      usage: "send <conversation> [--steer] <prompt…>",
      run: async (ctx, argv, io) => {
        const steerIndex = argv.indexOf("--steer");
        if (steerIndex !== -1) argv.splice(steerIndex, 1);
        const [id, ...words] = argv;
        if (!id || words.length === 0) {
          io.stderr("Usage: send <conversation> <prompt…>\n");
          return 2;
        }
        await engineFor(ctx).send(id, words.join(" "), { queue: true, steer: steerIndex !== -1 });
        return 0;
      },
    },
    {
      name: "cancel",
      summary: "Cancel the running turn",
      usage: "cancel <conversation>",
      run: async (ctx, argv, io) => {
        if (!argv[0]) {
          io.stderr("Usage: cancel <conversation>\n");
          return 2;
        }
        await engineFor(ctx).cancel(argv[0]);
        return 0;
      },
    },
    {
      name: "prepare",
      summary: "Install an agent in a sandbox ahead of time",
      usage: "prepare <sandbox> <agent>",
      run: async (ctx, argv, io) => {
        const [sandboxId, agent] = argv;
        if (!sandboxId || !agent) {
          io.stderr("Usage: prepare <sandbox> <agent>\n");
          return 2;
        }
        agentSpec(agent);
        const state = await engineFor(ctx).prepare(sandboxId, agent);
        if (state.state !== "ready") {
          io.stderr(`${state.error ?? "Preparing failed."}\n`);
          return 1;
        }
        io.stdout(`${agentName(agent)} is ready.\n`);
        return 0;
      },
    },
    {
      name: "rm",
      summary: "Delete a conversation",
      usage: "rm <conversation> --yes",
      run: async (ctx, argv, io) => {
        if (!argv[0] || !argv.includes("--yes")) {
          io.stderr("Usage: rm <conversation> --yes (deleting removes its history)\n");
          return 2;
        }
        await engineFor(ctx).delete(argv[0]);
        return 0;
      },
    },
  ],
  hooks: {
    "sandbox.started": (ctx, { sandboxId }) => {
      engineFor(ctx).followSandbox(sandboxId);
      return undefined;
    },
    "sandbox.beforeDelete": async (ctx, { sandboxId }) => {
      // Best effort: pull what hasn't been stored yet.
      const engine = engineFor(ctx);
      const open = engine.store
        .list({ sandboxId })
        .filter((c) => c.status === "running" || c.status === "waiting");
      if (open.length) {
        engine.followSandbox(sandboxId);
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      return undefined;
    },
    "sandbox.deleted": (ctx, { sandboxId }) => {
      engineFor(ctx).sandboxDeleted(sandboxId);
      return undefined;
    },
  },
  deactivate() {
    for (const engine of engines.values()) engine.dispose();
    engines.clear();
  },
});

export { AgentError };
