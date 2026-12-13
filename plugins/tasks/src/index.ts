import {
  type Action,
  type Badge,
  definePlugin,
  defineView,
  type FormField,
  type Json,
  type JsonObject,
  type ListItem,
  type ListSection,
  type PluginContext,
  type View,
} from "@lewdev/plugin-api";

import { CHANGED, slug, Tasks, USER } from "./service.js";
import {
  type Activity,
  type Actor,
  INBOX_KEY,
  PRIORITIES,
  type Priority,
  STATUSES,
  type Status,
  type Task,
  TaskError,
  type TaskFilter,
} from "./store.js";

/** One service per profile: its storage directory. */
const services = new Map<string, Tasks>();

export function tasksFor(ctx: PluginContext): Tasks {
  let tasks = services.get(ctx.storage.dir);
  if (!tasks) {
    tasks = new Tasks(ctx);
    services.set(ctx.storage.dir, tasks);
  }
  return tasks;
}

const STATUS_LABEL: Record<Status, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  cancelled: "Cancelled",
};
const STATUS_TONE: Record<Status, Badge["tone"]> = {
  backlog: "muted",
  todo: "default",
  in_progress: "running",
  in_review: "accent",
  done: "ok",
  cancelled: "muted",
};
const PRIORITY_TONE: Record<Priority, Badge["tone"]> = {
  none: "muted",
  low: "muted",
  medium: "default",
  high: "warn",
  urgent: "error",
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function actorLabel(actor: Actor): string {
  if (actor.kind === "user") return "You";
  return `${actor.agent ?? "An agent"} in ${actor.sandboxId}`;
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function taskItem(task: Task, extraActions: Action[] = []): ListItem {
  const badges: Badge[] = [{ text: STATUS_LABEL[task.status], tone: STATUS_TONE[task.status] }];
  if (task.priority !== "none")
    badges.push({ text: task.priority, tone: PRIORITY_TONE[task.priority] });
  if (task.createdBy.kind === "agent") badges.push({ text: "by agent", tone: "accent" });
  return {
    id: task.id,
    title: task.title,
    cells: [task.key, task.tags.join(", "), task.sandboxId ?? ""],
    badges,
    actions: [
      { id: "open", title: "Open", args: { task: task.id } },
      { id: "status", title: "Status", shortcut: "s", args: { task: task.id } },
      { id: "assign", title: "Assign", shortcut: "a", args: { task: task.id } },
      { id: "run", title: "Run with agent", shortcut: "r", args: { task: task.id } },
      { id: "tags", title: "Tags", shortcut: "t", args: { task: task.id } },
      ...extraActions,
    ],
  };
}

/** The actions on any list of tasks: they open pages for one task. */
const taskActions = {
  open: (_ctx: PluginContext, _state: Json, args: JsonObject) => ({
    navigate: { view: "task", params: { task: String(args.task) } },
  }),
  status: (_ctx: PluginContext, _state: Json, args: JsonObject) => ({
    navigate: { view: "status", params: { task: String(args.task) } },
  }),
  assign: (_ctx: PluginContext, _state: Json, args: JsonObject) => ({
    navigate: { view: "assign", params: { task: String(args.task) } },
  }),
  run: (_ctx: PluginContext, _state: Json, args: JsonObject) => ({
    navigate: { view: "run", params: { task: String(args.task) } },
  }),
  tags: (_ctx: PluginContext, _state: Json, args: JsonObject) => ({
    navigate: { view: "tags", params: { task: String(args.task) } },
  }),
};

function sectionsByStatus(tasks: Task[], statuses: readonly Status[]): ListSection[] {
  return statuses
    .map((status) => ({
      title: STATUS_LABEL[status],
      items: tasks.filter((task) => task.status === status).map((task) => taskItem(task)),
    }))
    .filter((section) => section.items.length > 0);
}

interface HomeState {
  [key: string]: Json;
  filtering: boolean;
  project: string;
  tag: string;
  sandbox: string;
  agents: boolean;
  closed: boolean;
}

const home = defineView<HomeState>({
  id: "tasks",
  title: "Tasks",
  placement: "home-tab",
  order: 20,
  watch: [CHANGED],
  initialState: {
    filtering: false,
    project: "",
    tag: "",
    sandbox: "",
    agents: false,
    closed: false,
  },
  render: (ctx, state): View => {
    const tasks = tasksFor(ctx);
    if (state.filtering) {
      return {
        type: "form",
        title: "Filter tasks",
        fields: [
          {
            id: "project",
            label: "Project",
            kind: "select",
            options: [
              { value: "", label: "All" },
              { value: INBOX_KEY, label: "Inbox (no project)" },
              ...tasks.store.projects().map((project) => ({
                value: project.key,
                label: `${project.key} · ${project.name}`,
              })),
            ],
            value: state.project,
          },
          {
            id: "tag",
            label: "Tag",
            kind: "select",
            options: [
              { value: "", label: "Any" },
              ...tasks.store.tags().map((tag) => ({ value: tag, label: tag })),
            ],
            value: state.tag,
          },
          { id: "sandbox", label: "Sandbox id", kind: "text", value: state.sandbox },
          {
            id: "agents",
            label: "Only tasks agents created",
            kind: "boolean",
            value: state.agents,
          },
          { id: "closed", label: "Show done and cancelled", kind: "boolean", value: state.closed },
        ],
        submit: { id: "apply", title: "Apply", style: "primary" },
        actions: [{ id: "clear", title: "Clear filters" }],
      };
    }
    const filter: TaskFilter = {
      ...(state.project ? { project: state.project } : {}),
      ...(state.tag ? { tag: state.tag } : {}),
      ...(state.sandbox ? { sandboxId: state.sandbox } : {}),
      ...(state.agents ? { createdByAgents: true } : {}),
      ...(state.closed ? {} : { open: true }),
    };
    const active = [
      state.project && `project ${state.project}`,
      state.tag && `tag ${state.tag}`,
      state.sandbox && `sandbox ${state.sandbox}`,
      state.agents && "created by agents",
      state.closed && "with closed",
    ].filter(Boolean);
    return {
      type: "list",
      title: "Tasks",
      columns: [
        { title: "Task" },
        { title: "Key", width: 10 },
        { title: "Tags", width: 18 },
        { title: "Sandbox", width: 14 },
      ],
      sections: sectionsByStatus(
        tasks.store.list(filter),
        state.closed ? STATUSES : STATUSES.slice(0, 4),
      ),
      empty: active.length ? "No tasks match the filters." : "No tasks yet. Press n to add one.",
      filterPlaceholder: "Filter by title",
      ...(active.length ? { note: `Showing ${active.join(", ")}.` } : {}),
      actions: [
        { id: "new", title: "New task", shortcut: "n", style: "primary" },
        { id: "filter", title: "Filters", shortcut: "f" },
        { id: "projects", title: "Projects", shortcut: "p" },
      ],
    };
  },
  onAction: {
    ...taskActions,
    new: (_ctx, state) => ({
      navigate: {
        view: "edit",
        params: state.project && state.project !== INBOX_KEY ? { project: state.project } : {},
      },
    }),
    filter: (_ctx, state) => ({ state: { ...state, filtering: true } }),
    clear: () => ({
      state: { filtering: false, project: "", tag: "", sandbox: "", agents: false, closed: false },
    }),
    apply: (_ctx, _state, args) => {
      const values = (args.values ?? {}) as Record<string, string | boolean>;
      return {
        state: {
          filtering: false,
          project: String(values.project ?? ""),
          tag: String(values.tag ?? ""),
          sandbox: String(values.sandbox ?? "").trim(),
          agents: values.agents === true,
          closed: values.closed === true,
        },
      };
    },
    projects: () => ({ navigate: { view: "projects" } }),
  },
});

const sandboxTab = defineView({
  id: "sandbox-tasks",
  title: "Tasks",
  placement: "sandbox-tab",
  order: 25,
  watch: [CHANGED],
  render: (ctx, _state, params): View => {
    const tasks = tasksFor(ctx);
    const sandboxId = String(params.sandboxId);
    const assigned = tasks.store.list({ sandboxId, open: true });
    const suggested = tasks.store
      .list({ status: "backlog", createdByAgents: true })
      .filter(
        (task) =>
          task.createdBy.kind === "agent" &&
          task.createdBy.sandboxId === sandboxId &&
          task.sandboxId !== sandboxId,
      );
    return {
      type: "list",
      title: "Tasks",
      columns: [
        { title: "Task" },
        { title: "Key", width: 10 },
        { title: "Tags", width: 18 },
        { title: "Sandbox", width: 14 },
      ],
      sections: [
        ...sectionsByStatus(assigned, STATUSES.slice(0, 4)),
        ...(suggested.length
          ? [{ title: "Suggested by agents here", items: suggested.map((task) => taskItem(task)) }]
          : []),
      ],
      empty: "No tasks assigned to this sandbox.",
      note: "Agents here can read these tasks, update them and create new ones with lewdev's tools.",
      actions: [{ id: "new", title: "New task here", shortcut: "n", style: "primary" }],
    };
  },
  onAction: {
    ...taskActions,
    new: (_ctx, _state, _args, params) => ({
      navigate: { view: "edit", params: { sandbox: params.sandboxId } },
    }),
  },
});

function timelineItem(entry: Activity, tasks: Tasks): ListItem {
  let title: string;
  if (entry.body) title = entry.body;
  else if (entry.field === "created") title = "Created the task";
  else if (entry.field === "status")
    title = `Status: ${STATUS_LABEL[entry.to as Status] ?? String(entry.to)}`;
  else if (entry.field === "sandboxId")
    title = entry.to ? `Assigned to ${String(entry.to)}` : "Unassigned";
  else if (entry.field === "conversationId")
    title = entry.to ? "Linked a conversation" : "Unlinked its conversation";
  else if (entry.field === "projectId") {
    title = entry.to
      ? `Moved to ${tasks.store.project(String(entry.to))?.key ?? "a project"}`
      : "Moved to the inbox";
  } else if (entry.field === "body") title = "Edited the description";
  else if (entry.field === "tags")
    title = `Tags: ${((entry.to as string[] | null) ?? []).join(", ") || "none"}`;
  else if (entry.field === "links") title = "Changed links";
  else
    title = `${entry.field}: ${typeof entry.to === "string" ? entry.to : JSON.stringify(entry.to)}`;
  return {
    id: entry.id,
    title,
    subtitle: `${actorLabel(entry.actor)} · ${shortDate(entry.at)}`,
    ...(entry.body ? { badges: [{ text: "comment" }] } : {}),
    ...(entry.actor.kind === "agent" ? { tone: "accent" as const } : {}),
  };
}

const taskPage = defineView({
  id: "task",
  title: (params) => String(params.task ?? "Task"),
  placement: "page",
  watch: [CHANGED],
  render: (ctx, _state, params): View => {
    const tasks = tasksFor(ctx);
    const task = tasks.store.task(String(params.task));
    if (!task) return { type: "message", title: "This task is gone.", tone: "warn" };
    const project = task.projectId ? tasks.store.project(task.projectId) : null;
    const parent = task.parentId ? tasks.store.task(task.parentId) : null;
    const subtasks = tasks.store.list({ parentId: task.id });
    const fields = [
      { label: "Status", value: STATUS_LABEL[task.status], tone: STATUS_TONE[task.status] },
      { label: "Priority", value: task.priority },
      { label: "Project", value: project ? `${project.key} · ${project.name}` : "Inbox" },
      { label: "Tags", value: task.tags.join(", ") || "none" },
      { label: "Sandbox", value: task.sandboxId ?? "unassigned" },
      ...(task.conversationId ? [{ label: "Conversation", value: task.conversationId }] : []),
      ...(parent ? [{ label: "Parent", value: `${parent.key} · ${parent.title}` }] : []),
      ...task.links.map((link) => ({ label: link.kind, value: link.value })),
      { label: "Created", value: `${actorLabel(task.createdBy)} · ${shortDate(task.createdAt)}` },
    ];
    const actions: Action[] = [
      { id: "edit", title: "Edit", shortcut: "e" },
      { id: "status", title: "Status", shortcut: "s", args: { task: task.id } },
      { id: "assign", title: "Assign", shortcut: "a", args: { task: task.id } },
      { id: "run", title: "Run with agent", shortcut: "r", args: { task: task.id } },
      { id: "comment", title: "Comment", shortcut: "m" },
      ...(task.conversationId
        ? [{ id: "conversation", title: "Open conversation", shortcut: "c" }]
        : []),
      { id: "subtask", title: "Add subtask", shortcut: "u" },
      {
        id: "delete",
        title: "Delete",
        shortcut: "x",
        style: "destructive",
        confirm: {
          title: `Delete ${task.key}?`,
          body: "The task and its timeline are deleted. Subtasks are kept, without a parent.",
          confirmLabel: "Delete",
        },
      },
    ];
    return {
      type: "stack",
      title: `${task.key} · ${task.title}`,
      children: [
        { type: "detail", fields, markdown: task.body || "_No description._", actions },
        ...(subtasks.length
          ? [
              {
                type: "list" as const,
                title: "Subtasks",
                items: subtasks.map((sub) => taskItem(sub)),
              },
            ]
          : []),
        {
          type: "list",
          title: "Timeline",
          items: tasks.store
            .activity(task.id)
            .reverse()
            .map((entry) => timelineItem(entry, tasks)),
        },
      ],
    };
  },
  onAction: {
    ...taskActions,
    edit: (_ctx, _state, _args, params) => ({
      navigate: { view: "edit", params: { task: params.task } },
    }),
    comment: (_ctx, _state, _args, params) => ({
      navigate: { view: "comment", params: { task: params.task } },
    }),
    subtask: (ctx, _state, _args, params) => {
      const task = tasksFor(ctx).store.require(String(params.task));
      const project = task.projectId ? tasksFor(ctx).store.project(task.projectId) : null;
      return {
        navigate: {
          view: "edit",
          params: {
            parent: task.id,
            ...(project ? { project: project.key } : {}),
            ...(task.sandboxId ? { sandbox: task.sandboxId } : {}),
          },
        },
      };
    },
    conversation: (ctx, _state, _args, params) => {
      const task = tasksFor(ctx).store.require(String(params.task));
      return {
        navigate: {
          view: "coding-agents:conversation",
          params: { conversation: task.conversationId },
        },
      };
    },
    delete: (ctx, _state, _args, params) => {
      tasksFor(ctx).remove(String(params.task));
      return { back: true, toast: { message: "Task deleted.", tone: "ok" } };
    },
  },
});

function projectOptions(tasks: Tasks): { value: string; label: string }[] {
  return [
    { value: "", label: "Inbox (no project)" },
    ...tasks.store
      .projects()
      .map((project) => ({ value: project.id, label: `${project.key} · ${project.name}` })),
  ];
}

const editForm = defineView({
  id: "edit",
  title: (params) => (params.task ? "Edit task" : "New task"),
  placement: "page",
  initialState: { error: "" },
  render: (ctx, state, params): View => {
    const tasks = tasksFor(ctx);
    const task = params.task ? tasks.store.task(String(params.task)) : null;
    if (params.task && !task) return { type: "message", title: "This task is gone.", tone: "warn" };
    const projectId =
      task?.projectId ??
      (params.project ? (tasks.store.project(String(params.project))?.id ?? "") : "");
    const fields: FormField[] = [
      { id: "title", label: "Title", kind: "text", required: true, value: task?.title ?? "" },
      {
        id: "body",
        label: "Description",
        kind: "multiline",
        value: task?.body ?? "",
        placeholder: "Markdown",
      },
      {
        id: "project",
        label: "Project",
        kind: "select",
        options: projectOptions(tasks),
        value: projectId,
      },
      {
        id: "status",
        label: "Status",
        kind: "select",
        options: STATUSES.map((status) => ({ value: status, label: STATUS_LABEL[status] })),
        value: task?.status ?? "todo",
      },
      {
        id: "priority",
        label: "Priority",
        kind: "select",
        options: PRIORITIES.map((priority) => ({ value: priority, label: priority })),
        value: task?.priority ?? "none",
      },
      {
        id: "tags",
        label: "Tags",
        kind: "tags",
        value: task?.tags ?? [],
        suggestions: tasks.store.tags(),
      },
    ];
    return {
      type: "form",
      title: task ? `Edit ${task.key}` : "New task",
      fields,
      submit: { id: "save", title: task ? "Save" : "Create", style: "primary" },
      ...(state.error ? { error: state.error } : {}),
    };
  },
  onAction: {
    save: (ctx, _state, args, params) => {
      const tasks = tasksFor(ctx);
      const values = (args.values ?? {}) as Record<string, string | string[]>;
      const changes = {
        title: String(values.title ?? ""),
        body: String(values.body ?? ""),
        projectId: values.project ? String(values.project) : null,
        status: String(values.status ?? "todo") as Status,
        priority: String(values.priority ?? "none") as Priority,
        tags: Array.isArray(values.tags) ? values.tags : [],
      };
      try {
        if (params.task) {
          tasks.change(String(params.task), changes);
          return { back: true };
        }
        const task = tasks.create({
          ...changes,
          ...(params.parent ? { parentId: String(params.parent) } : {}),
          ...(params.sandbox ? { sandboxId: String(params.sandbox) } : {}),
        });
        return {
          navigate: { view: "task", params: { task: task.key } },
          toast: { message: `Created ${task.key}.`, tone: "ok" },
        };
      } catch (error) {
        return { state: { error: message(error) } };
      }
    },
  },
});

const statusForm = defineView({
  id: "status",
  title: "Status",
  placement: "page",
  render: (ctx, _state, params): View => {
    const task = tasksFor(ctx).store.task(String(params.task));
    if (!task) return { type: "message", title: "This task is gone.", tone: "warn" };
    return {
      type: "form",
      title: `${task.key} · ${task.title}`,
      fields: [
        {
          id: "status",
          label: "Status",
          kind: "select",
          options: STATUSES.map((status) => ({ value: status, label: STATUS_LABEL[status] })),
          value: task.status,
        },
      ],
      submit: { id: "save", title: "Save", style: "primary" },
    };
  },
  onAction: {
    save: (ctx, _state, args, params) => {
      tasksFor(ctx).change(String(params.task), {
        status: String((args.values as JsonObject).status) as Status,
      });
      return { back: true };
    },
  },
});

const tagsForm = defineView({
  id: "tags",
  title: "Tags",
  placement: "page",
  render: (ctx, _state, params): View => {
    const tasks = tasksFor(ctx);
    const task = tasks.store.task(String(params.task));
    if (!task) return { type: "message", title: "This task is gone.", tone: "warn" };
    return {
      type: "form",
      title: `${task.key} · ${task.title}`,
      fields: [
        {
          id: "tags",
          label: "Tags",
          kind: "tags",
          value: task.tags,
          suggestions: tasks.store.tags(),
        },
      ],
      submit: { id: "save", title: "Save", style: "primary" },
    };
  },
  onAction: {
    save: (ctx, _state, args, params) => {
      const tags = (args.values as JsonObject).tags;
      tasksFor(ctx).change(String(params.task), {
        tags: Array.isArray(tags) ? (tags as string[]) : [],
      });
      return { back: true };
    },
  },
});

async function sandboxOptions(ctx: PluginContext): Promise<{ value: string; label: string }[]> {
  try {
    return (await ctx.sandboxes.list()).map((sandbox) => ({
      value: sandbox.id,
      label: `${sandbox.name || sandbox.id} (${sandbox.status})`,
    }));
  } catch {
    return [];
  }
}

const assignForm = defineView({
  id: "assign",
  title: "Assign",
  placement: "page",
  render: async (ctx, _state, params): Promise<View> => {
    const task = tasksFor(ctx).store.task(String(params.task));
    if (!task) return { type: "message", title: "This task is gone.", tone: "warn" };
    const options = await sandboxOptions(ctx);
    if (task.sandboxId && !options.some((option) => option.value === task.sandboxId)) {
      options.unshift({ value: task.sandboxId, label: task.sandboxId });
    }
    return {
      type: "form",
      title: `Assign ${task.key}`,
      fields: [
        {
          id: "sandbox",
          label: "Sandbox",
          kind: "select",
          options: [{ value: "", label: "Unassigned" }, ...options],
          value: task.sandboxId ?? "",
          help: "Agents in the sandbox can read and update the tasks assigned to it.",
        },
      ],
      submit: { id: "save", title: "Save", style: "primary" },
    };
  },
  onAction: {
    save: (ctx, _state, args, params) => {
      const sandbox = String((args.values as JsonObject).sandbox ?? "");
      tasksFor(ctx).change(String(params.task), { sandboxId: sandbox || null });
      return { back: true };
    },
  },
});

const commentForm = defineView({
  id: "comment",
  title: "Comment",
  placement: "page",
  initialState: { error: "" },
  render: (ctx, state, params): View => {
    const task = tasksFor(ctx).store.task(String(params.task));
    if (!task) return { type: "message", title: "This task is gone.", tone: "warn" };
    return {
      type: "form",
      title: `Comment on ${task.key}`,
      fields: [{ id: "body", label: "Comment", kind: "multiline", required: true }],
      submit: { id: "save", title: "Comment", style: "primary" },
      ...(state.error ? { error: state.error } : {}),
    };
  },
  onAction: {
    save: (ctx, _state, args, params) => {
      try {
        tasksFor(ctx).addComment(
          String(params.task),
          String((args.values as JsonObject).body ?? ""),
        );
        return { back: true };
      } catch (error) {
        return { state: { error: message(error) } };
      }
    },
  },
});

const runForm = defineView({
  id: "run",
  title: "Run with agent",
  placement: "page",
  initialState: { error: "" },
  render: async (ctx, state, params): Promise<View> => {
    const tasks = tasksFor(ctx);
    const task = tasks.store.task(String(params.task));
    if (!task) return { type: "message", title: "This task is gone.", tone: "warn" };
    const agents = tasks.agentsService();
    if (!agents) {
      return {
        type: "message",
        title: "Running a task needs the coding-agents plugin.",
        body: "Install it with `lewdev plugin install coding-agents`, then restart lewdev.",
        tone: "warn",
      };
    }
    const sandboxes = await sandboxOptions(ctx);
    const project = task.projectId ? tasks.store.project(task.projectId) : null;
    const preferred = task.sandboxId ?? project?.defaultSandbox ?? sandboxes[0]?.value ?? "";
    return {
      type: "form",
      title: `Run ${task.key} with an agent`,
      fields: [
        {
          id: "sandbox",
          label: "Sandbox",
          kind: "select",
          options: sandboxes,
          value: preferred,
          required: true,
        },
        {
          id: "agent",
          label: "Agent",
          kind: "select",
          options: agents.agents().map((agent) => ({ value: agent.id, label: agent.name })),
          value: "claude-code",
        },
        { id: "directory", label: "Directory", kind: "text", value: "/root" },
        {
          id: "branch",
          label: "Worktree branch",
          kind: "text",
          value: `${task.key.toLowerCase()}-${slug(task.title)}`,
          help: "The agent works in a new git worktree on this branch. Clear it to work in the directory itself.",
        },
      ],
      submit: { id: "start", title: "Start", style: "primary" },
      ...(state.error ? { error: state.error } : {}),
    };
  },
  onAction: {
    start: async (ctx, _state, args, params) => {
      const values = (args.values ?? {}) as Record<string, string>;
      try {
        const { conversationId } = await tasksFor(ctx).run(String(params.task), {
          agent: values.agent || "claude-code",
          ...(values.sandbox ? { sandboxId: values.sandbox } : {}),
          ...(values.branch ? { branch: values.branch } : {}),
          ...(values.directory ? { directory: values.directory } : {}),
        });
        return {
          navigate: {
            view: "coding-agents:conversation",
            params: { conversation: conversationId },
          },
        };
      } catch (error) {
        return { state: { error: message(error) } };
      }
    },
  },
});

const projectsPage = defineView({
  id: "projects",
  title: "Projects",
  placement: "page",
  watch: [CHANGED],
  render: (ctx): View => {
    const tasks = tasksFor(ctx);
    return {
      type: "list",
      title: "Projects",
      columns: [
        { title: "Project" },
        { title: "Open tasks", width: 10 },
        { title: "Default sandbox", width: 16 },
      ],
      items: tasks.store.projects({ archived: true }).map((project) => ({
        id: project.id,
        title: `${project.key} · ${project.name}`,
        subtitle: project.repo ?? "",
        cells: [
          String(tasks.store.list({ project: project.id, open: true }).length),
          project.defaultSandbox ?? "",
        ],
        ...(project.archived ? { badges: [{ text: "archived", tone: "muted" as const }] } : {}),
        actions: [
          { id: "edit", title: "Edit", args: { project: project.id } },
          {
            id: "delete-move",
            title: "Delete, keep tasks",
            args: { project: project.id },
            style: "destructive",
            confirm: {
              title: `Delete ${project.key}?`,
              body: "Its tasks move to the inbox and get new TASK- numbers.",
              confirmLabel: "Delete project",
            },
          },
          {
            id: "delete-all",
            title: "Delete with its tasks",
            args: { project: project.id },
            style: "destructive",
            confirm: {
              title: `Delete ${project.key} and all its tasks?`,
              body: "The project, its tasks and their timelines are deleted.",
              confirmLabel: "Delete everything",
            },
          },
        ],
      })),
      empty: "No projects yet. Tasks without one go to the inbox.",
      actions: [{ id: "new", title: "New project", shortcut: "n", style: "primary" }],
    };
  },
  onAction: {
    new: () => ({ navigate: { view: "project" } }),
    edit: (_ctx, _state, args) => ({
      navigate: { view: "project", params: { project: String(args.project) } },
    }),
    "delete-move": (ctx, _state, args) => {
      tasksFor(ctx).store.deleteProject(String(args.project), "move");
      ctx.events.emit(CHANGED, null);
      return { toast: { message: "Project deleted; its tasks are in the inbox.", tone: "ok" } };
    },
    "delete-all": (ctx, _state, args) => {
      tasksFor(ctx).store.deleteProject(String(args.project), "delete");
      ctx.events.emit(CHANGED, null);
      return { toast: { message: "Project and tasks deleted.", tone: "ok" } };
    },
  },
});

const projectForm = defineView({
  id: "project",
  title: (params) => (params.project ? "Edit project" : "New project"),
  placement: "page",
  initialState: { error: "" },
  render: async (ctx, state, params): Promise<View> => {
    const project = params.project ? tasksFor(ctx).store.project(String(params.project)) : null;
    const sandboxes = await sandboxOptions(ctx);
    return {
      type: "form",
      title: project ? `Edit ${project.key}` : "New project",
      fields: [
        ...(project
          ? []
          : [
              {
                id: "key",
                label: "Key",
                kind: "text" as const,
                required: true,
                placeholder: "WEB",
                help: "Short, in capitals: tasks are numbered WEB-1, WEB-2…",
              },
            ]),
        { id: "name", label: "Name", kind: "text", required: true, value: project?.name ?? "" },
        {
          id: "repo",
          label: "Repository",
          kind: "url",
          value: project?.repo ?? "",
          placeholder: "https://github.com/…",
        },
        {
          id: "sandbox",
          label: "Default sandbox",
          kind: "select",
          options: [{ value: "", label: "None" }, ...sandboxes],
          value: project?.defaultSandbox ?? "",
          help: "Agents there may work on this project's tasks.",
        },
        ...(project
          ? [
              {
                id: "archived",
                label: "Archived",
                kind: "boolean" as const,
                value: project.archived,
              },
            ]
          : []),
      ],
      submit: { id: "save", title: project ? "Save" : "Create", style: "primary" },
      ...(state.error ? { error: state.error } : {}),
    };
  },
  onAction: {
    save: (ctx, _state, args, params) => {
      const values = (args.values ?? {}) as Record<string, string | boolean>;
      const store = tasksFor(ctx).store;
      try {
        if (params.project) {
          store.updateProject(String(params.project), {
            name: String(values.name ?? ""),
            repo: String(values.repo ?? ""),
            defaultSandbox: String(values.sandbox ?? ""),
            archived: values.archived === true,
          });
        } else {
          store.createProject({
            key: String(values.key ?? ""),
            name: String(values.name ?? ""),
            ...(values.repo ? { repo: String(values.repo) } : {}),
            ...(values.sandbox ? { defaultSandbox: String(values.sandbox) } : {}),
          });
        }
        ctx.events.emit(CHANGED, null);
        return { back: true };
      } catch (error) {
        return { state: { error: message(error) } };
      }
    },
  },
});

// ---------------------------------------------------------------- CLI

function takeFlag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  argv.splice(index, 2);
  return value;
}

function takeAll(argv: string[], name: string): string[] {
  const values: string[] = [];
  for (let value = takeFlag(argv, name); value !== undefined; value = takeFlag(argv, name))
    values.push(value);
  return values;
}

function taskLine(task: Task): string {
  const tags = task.tags.length ? `  [${task.tags.join(", ")}]` : "";
  const sandbox = task.sandboxId ? `  @${task.sandboxId}` : "";
  return `${task.key.padEnd(9)} ${task.status.padEnd(11)} ${task.title}${tags}${sandbox}\n`;
}

async function cli(
  fn: () => Promise<number> | number,
  io: { stderr(text: string): void },
): Promise<number> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof TaskError) {
      io.stderr(`${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

const TASK_INPUT = {
  type: "object",
  properties: {
    task: { type: "string", description: "The task's key, like WEB-14, or its id." },
  },
  required: ["task"],
};

export default definePlugin({
  settings: {
    agentsAnyProject: {
      type: "boolean",
      label: "Agents may change tasks in any project",
      help: "Off: an agent may only change tasks assigned to its sandbox, in its sandbox's projects, or in the inbox.",
      default: false,
    },
  },
  views: [
    home,
    sandboxTab,
    taskPage,
    editForm,
    statusForm,
    tagsForm,
    assignForm,
    commentForm,
    runForm,
    projectsPage,
    projectForm,
  ],
  services: { tasks: (ctx) => tasksFor(ctx) },
  actions: [
    {
      id: "new-task",
      title: "New task for this sandbox",
      scope: "sandbox",
      run: async (_ctx, _args, params) => ({
        navigate: { view: "edit", params: { sandbox: params.sandboxId } },
      }),
    },
  ],
  agentTools: [
    {
      name: "task_list",
      description:
        "List lewdev tasks: by default the open ones assigned to this sandbox. Filter with status, tag or project; all: true lists beyond this sandbox.",
      inputSchema: {
        type: "object",
        properties: {
          status: { type: "string", enum: [...STATUSES] },
          tag: { type: "string" },
          project: { type: "string", description: "A project key, like WEB." },
          all: { type: "boolean" },
        },
      },
      offline: "cache",
      cacheFile: "tasks/assigned.json",
      run: (ctx, input, caller) => tasksFor(ctx).agentList(input, caller),
    },
    {
      name: "task_get",
      description:
        "Read one lewdev task: its description, status, links, subtasks and recent activity.",
      inputSchema: TASK_INPUT,
      offline: "cache",
      cacheFile: "tasks/assigned.json",
      run: (ctx, input, caller) => tasksFor(ctx).agentGet(input, caller),
    },
    {
      name: "task_create",
      description:
        "Create a lewdev task, for follow-up work you shouldn't do now. It lands in the backlog, tagged agent, unless you give a status.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string" },
          body: { type: "string", description: "Markdown: what and why." },
          tags: { type: "array", items: { type: "string" } },
          project: { type: "string", description: "A project key; leave out for the inbox." },
          parent: { type: "string", description: "The parent task's key, for a subtask." },
          priority: { type: "string", enum: [...PRIORITIES] },
          status: { type: "string", enum: ["backlog", "todo"] },
        },
        required: ["title"],
      },
      offline: "queue",
      run: (ctx, input, caller) => tasksFor(ctx).agentCreate(input, caller),
    },
    {
      name: "task_update",
      description:
        'Update a lewdev task: status (set "in_review" when you finish one you were given), tags, body, or add_link {kind: branch|commit|pr|url, value}.',
      inputSchema: {
        type: "object",
        properties: {
          ...TASK_INPUT.properties,
          status: { type: "string", enum: [...STATUSES] },
          tags: { type: "array", items: { type: "string" } },
          body: { type: "string" },
          priority: { type: "string", enum: [...PRIORITIES] },
          add_link: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["branch", "commit", "pr", "url"] },
              value: { type: "string" },
            },
            required: ["kind", "value"],
          },
        },
        required: ["task"],
      },
      offline: "queue",
      run: (ctx, input, caller) => tasksFor(ctx).agentUpdate(input, caller),
    },
    {
      name: "task_comment",
      description:
        "Add a comment to a lewdev task's timeline: progress, a finding, a question for the user.",
      inputSchema: {
        type: "object",
        properties: { ...TASK_INPUT.properties, body: { type: "string" } },
        required: ["task", "body"],
      },
      offline: "queue",
      run: (ctx, input, caller) => tasksFor(ctx).agentComment(input, caller),
    },
  ],
  commands: [
    {
      name: "ls",
      summary: "List tasks",
      usage: "ls [--project KEY] [--tag t] [--sandbox id] [--status s] [--all]",
      run: (ctx, argv, io) =>
        cli(() => {
          const project = takeFlag(argv, "--project");
          const tag = takeFlag(argv, "--tag");
          const sandboxId = takeFlag(argv, "--sandbox");
          const status = takeFlag(argv, "--status") as Status | undefined;
          const all = argv.includes("--all");
          const tasks = tasksFor(ctx).store.list({
            ...(project ? { project } : {}),
            ...(tag ? { tag } : {}),
            ...(sandboxId ? { sandboxId } : {}),
            ...(status ? { status } : all ? {} : { open: true }),
          });
          if (tasks.length === 0) io.stdout("No tasks.\n");
          for (const task of tasks) io.stdout(taskLine(task));
          return 0;
        }, io),
    },
    {
      name: "add",
      summary: "Add a task",
      usage:
        'add "title" [--project KEY] [--tag t]… [--body text] [--priority p] [--sandbox id] [--status s]',
      run: (ctx, argv, io) =>
        cli(() => {
          const project = takeFlag(argv, "--project");
          const tags = takeAll(argv, "--tag");
          const body = takeFlag(argv, "--body");
          const priority = takeFlag(argv, "--priority") as Priority | undefined;
          const sandboxId = takeFlag(argv, "--sandbox");
          const status = takeFlag(argv, "--status") as Status | undefined;
          const title = argv.join(" ");
          if (!title) {
            io.stderr('Usage: add "title" [--project KEY] [--tag t]\n');
            return 2;
          }
          const task = tasksFor(ctx).create({
            title,
            tags,
            ...(project ? { projectId: project } : {}),
            ...(body ? { body } : {}),
            ...(priority ? { priority } : {}),
            ...(sandboxId ? { sandboxId } : {}),
            ...(status ? { status } : {}),
          });
          io.stdout(`${task.key}\n`);
          return 0;
        }, io),
    },
    {
      name: "show",
      summary: "Show a task and its timeline",
      usage: "show KEY",
      run: (ctx, argv, io) =>
        cli(() => {
          const tasks = tasksFor(ctx);
          const task = tasks.store.require(argv[0] ?? "");
          io.stdout(`${task.key}  ${task.title}\n`);
          io.stdout(
            `status ${task.status} · priority ${task.priority} · tags ${task.tags.join(", ") || "none"}\n`,
          );
          if (task.sandboxId) io.stdout(`sandbox ${task.sandboxId}\n`);
          for (const link of task.links) io.stdout(`${link.kind} ${link.value}\n`);
          if (task.body) io.stdout(`\n${task.body}\n`);
          io.stdout("\n");
          for (const entry of tasks.store.activity(task.id)) {
            const item = timelineItem(entry, tasks);
            io.stdout(`${shortDate(entry.at)}  ${actorLabel(entry.actor)}: ${item.title}\n`);
          }
          return 0;
        }, io),
    },
    {
      name: "edit",
      summary: "Change a task's fields",
      usage:
        "edit KEY [--title t] [--body b] [--status s] [--priority p] [--tag t]… [--project KEY]",
      run: (ctx, argv, io) =>
        cli(() => {
          const title = takeFlag(argv, "--title");
          const body = takeFlag(argv, "--body");
          const status = takeFlag(argv, "--status");
          const priority = takeFlag(argv, "--priority");
          const project = takeFlag(argv, "--project");
          const tags = takeAll(argv, "--tag");
          const key = argv[0];
          if (!key) {
            io.stderr("Usage: edit KEY [--title t] …\n");
            return 2;
          }
          const tasks = tasksFor(ctx);
          const changes = tasks.parseChanges({
            ...(title !== undefined ? { title } : {}),
            ...(body !== undefined ? { body } : {}),
            ...(status !== undefined ? { status } : {}),
            ...(priority !== undefined ? { priority } : {}),
            ...(tags.length ? { tags } : {}),
          });
          if (project !== undefined)
            changes.projectId = project.toUpperCase() === INBOX_KEY ? null : project;
          const task = tasks.change(key, changes);
          io.stdout(taskLine(task));
          return 0;
        }, io),
    },
    {
      name: "done",
      summary: "Mark a task done",
      usage: "done KEY",
      run: (ctx, argv, io) =>
        cli(() => {
          const task = tasksFor(ctx).change(argv[0] ?? "", { status: "done" });
          io.stdout(taskLine(task));
          return 0;
        }, io),
    },
    {
      name: "assign",
      summary: "Assign a task to a sandbox (or --none)",
      usage: "assign KEY <sandbox>|--none",
      run: (ctx, argv, io) =>
        cli(() => {
          const [key, sandbox] = argv;
          if (!key || !sandbox) {
            io.stderr("Usage: assign KEY <sandbox>|--none\n");
            return 2;
          }
          const task = tasksFor(ctx).change(key, {
            sandboxId: sandbox === "--none" ? null : sandbox,
          });
          io.stdout(taskLine(task));
          return 0;
        }, io),
    },
    {
      name: "comment",
      summary: "Comment on a task",
      usage: "comment KEY <text…>",
      run: (ctx, argv, io) =>
        cli(() => {
          const [key, ...words] = argv;
          if (!key || !words.length) {
            io.stderr("Usage: comment KEY <text…>\n");
            return 2;
          }
          tasksFor(ctx).addComment(key, words.join(" "), USER);
          return 0;
        }, io),
    },
    {
      name: "run",
      summary: "Hand a task to a coding agent",
      usage: "run KEY [--agent claude-code] [--sandbox id] [--branch b] [--dir path]",
      run: (ctx, argv, io) =>
        cli(async () => {
          const agent = takeFlag(argv, "--agent") ?? "claude-code";
          const sandboxId = takeFlag(argv, "--sandbox");
          const branch = takeFlag(argv, "--branch");
          const directory = takeFlag(argv, "--dir");
          const key = argv[0];
          if (!key) {
            io.stderr("Usage: run KEY [--agent a] [--sandbox id]\n");
            return 2;
          }
          io.stderr(`Starting ${agent}…\n`);
          const { task, conversationId } = await tasksFor(ctx).run(key, {
            agent,
            ...(sandboxId ? { sandboxId } : {}),
            ...(branch ? { branch } : {}),
            ...(directory ? { directory } : {}),
          });
          io.stdout(
            `${task.key} → ${conversationId}\nFollow it with: lewdev coding-agents show ${conversationId} --follow\n`,
          );
          return 0;
        }, io),
    },
    {
      name: "projects",
      summary: "List or add projects",
      usage: 'projects [ls | add KEY "Name" [--repo url] [--sandbox id]]',
      run: (ctx, argv, io) =>
        cli(() => {
          const store = tasksFor(ctx).store;
          const [sub = "ls", ...rest] = argv;
          if (sub === "add") {
            const repo = takeFlag(rest, "--repo");
            const sandbox = takeFlag(rest, "--sandbox");
            const [key, ...name] = rest;
            if (!key || !name.length) {
              io.stderr('Usage: projects add KEY "Name"\n');
              return 2;
            }
            const project = store.createProject({
              key,
              name: name.join(" "),
              ...(repo ? { repo } : {}),
              ...(sandbox ? { defaultSandbox: sandbox } : {}),
            });
            ctx.events.emit(CHANGED, null);
            io.stdout(`${project.key}\n`);
            return 0;
          }
          if (sub !== "ls") {
            io.stderr('Usage: projects [ls | add KEY "Name"]\n');
            return 2;
          }
          const projects = store.projects({ archived: true });
          if (projects.length === 0) io.stdout("No projects.\n");
          for (const project of projects) {
            io.stdout(
              `${project.key.padEnd(8)} ${project.name}${project.archived ? " (archived)" : ""}\n`,
            );
          }
          return 0;
        }, io),
    },
  ],
  hooks: {
    "sandbox.started": (ctx, { sandboxId }) => {
      tasksFor(ctx).scheduleSnapshot(sandboxId, 2_000);
      return undefined;
    },
    "sandbox.deleted": (ctx, { sandboxId }) => {
      tasksFor(ctx).sandboxDeleted(sandboxId);
      return undefined;
    },
    "turn.finished": (ctx, payload) => {
      tasksFor(ctx).turnFinished(payload);
      return undefined;
    },
  },
  deactivate() {
    for (const tasks of services.values()) tasks.dispose();
    services.clear();
  },
});
