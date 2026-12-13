import {
  type Action,
  type ActionResult,
  definePlugin,
  defineView,
  type JsonObject,
  type ListItem,
  type ListSection,
  type PluginContext,
  type View,
  type ViewParams,
} from "@lewdev/plugin-api";

import { Git, GitError, type StatusEntry } from "./git.js";

const gits = new WeakMap<PluginContext, Git>();
export function gitFor(ctx: PluginContext): Git {
  let git = gits.get(ctx);
  if (!git) {
    git = new Git(ctx);
    gits.set(ctx, git);
  }
  return git;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Renders a view, showing git's complaint instead of failing. */
async function guarded(render: () => Promise<View>): Promise<View> {
  try {
    return await render();
  } catch (error) {
    if (error instanceof GitError)
      return { type: "message", title: "git couldn't do that", body: error.message, tone: "error" };
    throw error;
  }
}

/** Runs an action, turning git's complaints into a toast. */
async function attempt(
  run: () => Promise<ActionResult | undefined>,
): Promise<ActionResult | undefined> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof GitError) return { toast: { message: error.message, tone: "error" } };
    throw error;
  }
}

function repoParams(params: ViewParams, extra: Record<string, string> = {}): ViewParams {
  return {
    sandboxId: params.sandboxId,
    ...(params.sandboxLabel ? { sandboxLabel: params.sandboxLabel } : {}),
    dir: String(params.dir),
    ...extra,
  };
}

const LETTER: Record<string, string> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type changed",
  U: "conflict",
  "?": "untracked",
};

function fileItem(
  entry: StatusEntry,
  kind: "staged" | "unstaged" | "untracked" | "conflicted",
): ListItem {
  const letter = kind === "staged" ? entry.index : kind === "untracked" ? "?" : entry.worktree;
  const actions: Action[] = [
    { id: "diff", title: "Diff", args: { path: entry.path, staged: kind === "staged" } },
    kind === "staged"
      ? { id: "unstage", title: "Unstage", shortcut: "s", args: { path: entry.path } }
      : { id: "stage", title: "Stage", shortcut: "s", args: { path: entry.path } },
  ];
  if (kind !== "staged") {
    actions.push({
      id: "discard",
      title: kind === "untracked" ? "Delete file" : "Discard changes",
      shortcut: "x",
      style: "destructive",
      args: { path: entry.path, untracked: kind === "untracked" },
      confirm: {
        title:
          kind === "untracked" ? `Delete ${entry.path}?` : `Discard the changes to ${entry.path}?`,
        body:
          kind === "untracked"
            ? "It isn't tracked by git, so it can't be brought back."
            : "They go back to the last commit; this can't be undone.",
        confirmLabel: kind === "untracked" ? "Delete" : "Discard",
      },
    });
  }
  return {
    id: `${kind}:${entry.path}`,
    title: entry.from ? `${entry.from} → ${entry.path}` : entry.path,
    cells: [LETTER[letter] ?? letter],
    tone: kind === "conflicted" ? "error" : kind === "staged" ? "ok" : "default",
    actions,
  };
}

interface TabState {
  [key: string]: string | boolean;
  dir: string;
  choosing: boolean;
}

const tab = defineView<TabState>({
  id: "git",
  title: "Git",
  placement: "sandbox-tab",
  order: 35,
  initialState: { dir: "", choosing: false },
  refreshEvery: 10_000,
  render: (ctx, state, params) =>
    guarded(async (): Promise<View> => {
      const git = gitFor(ctx);
      const sandboxId = String(params.sandboxId);
      if (state.choosing) {
        return {
          type: "form",
          title: "Open a repository",
          fields: [
            {
              id: "dir",
              label: "Directory",
              kind: "text",
              required: true,
              value: state.dir || "/root",
              placeholder: "/root/app",
            },
          ],
          submit: { id: "open-dir", title: "Open", style: "primary" },
          actions: [{ id: "cancel-choose", title: "Cancel" }],
        };
      }
      if (!state.dir) {
        const repos = await git.repositories(sandboxId);
        if (repos.length === 1) return renderRepo(ctx, sandboxId, repos[0] as string);
        return {
          type: "list",
          title: "Repositories",
          items: repos.map((dir) => ({
            id: dir,
            title: dir,
            actions: [{ id: "open-repo", title: "Open", args: { dir } }],
          })),
          empty:
            "No git repositories under /root. Clone one in a terminal, or open another directory.",
          actions: [{ id: "choose", title: "Open another directory", shortcut: "o" }],
        };
      }
      return renderRepo(ctx, sandboxId, state.dir);
    }),
  onAction: {
    "open-repo": (_ctx, _state, args) => ({ state: { dir: String(args.dir), choosing: false } }),
    choose: (_ctx, state) => ({ state: { ...state, choosing: true } }),
    "cancel-choose": (_ctx, state) => ({ state: { ...state, choosing: false } }),
    "open-dir": (_ctx, _state, args) => {
      const dir =
        String((args.values as JsonObject | undefined)?.dir ?? "").replace(/\/+$/, "") || "/";
      if (!dir.startsWith("/"))
        return { toast: { message: "Give an absolute path.", tone: "error" } };
      return { state: { dir, choosing: false } };
    },
    refresh: () => undefined,
    diff: (_ctx, state, args, params) => ({
      navigate: {
        view: "diff",
        params: repoParams(
          { ...params, dir: args.dir ?? state.dir },
          {
            ...(args.path ? { path: String(args.path) } : {}),
            ...(args.staged ? { staged: "1" } : {}),
          },
        ),
      },
    }),
    commit: (_ctx, state, args, params) => ({
      navigate: { view: "commit", params: repoParams({ ...params, dir: args.dir ?? state.dir }) },
    }),
    log: (_ctx, state, args, params) => ({
      navigate: { view: "log", params: repoParams({ ...params, dir: args.dir ?? state.dir }) },
    }),
    branches: (_ctx, state, args, params) => ({
      navigate: { view: "branches", params: repoParams({ ...params, dir: args.dir ?? state.dir }) },
    }),
    worktrees: (_ctx, state, args, params) => ({
      navigate: {
        view: "worktrees",
        params: repoParams({ ...params, dir: args.dir ?? state.dir }),
      },
    }),
    stage: (ctx, state, args, params) =>
      attempt(async () => {
        await gitFor(ctx).stage(
          String(params.sandboxId),
          String(args.dir ?? state.dir),
          args.path ? String(args.path) : undefined,
        );
        return undefined;
      }),
    unstage: (ctx, state, args, params) =>
      attempt(async () => {
        await gitFor(ctx).unstage(
          String(params.sandboxId),
          String(args.dir ?? state.dir),
          args.path ? String(args.path) : undefined,
        );
        return undefined;
      }),
    discard: (ctx, state, args, params) =>
      attempt(async () => {
        await gitFor(ctx).discard(
          String(params.sandboxId),
          String(args.dir ?? state.dir),
          String(args.path),
          args.untracked === true,
        );
        return { toast: { message: `Discarded ${String(args.path)}.`, tone: "ok" } };
      }),
    push: (ctx, state, args, params) =>
      attempt(async () => {
        const output = await gitFor(ctx).push(
          String(params.sandboxId),
          String(args.dir ?? state.dir),
        );
        return { toast: { message: output.split("\n").at(-1) || "Pushed.", tone: "ok" } };
      }),
    pull: (ctx, state, args, params) =>
      attempt(async () => {
        const output = await gitFor(ctx).pull(
          String(params.sandboxId),
          String(args.dir ?? state.dir),
        );
        return { toast: { message: output.split("\n").at(-1) || "Pulled.", tone: "ok" } };
      }),
  },
});

async function renderRepo(ctx: PluginContext, sandboxId: string, dir: string): Promise<View> {
  const status = await gitFor(ctx).statusOf(sandboxId, dir);
  const sections: ListSection[] = [
    { title: "Conflicts", items: status.conflicted.map((entry) => fileItem(entry, "conflicted")) },
    { title: "Staged", items: status.staged.map((entry) => fileItem(entry, "staged")) },
    { title: "Changes", items: status.unstaged.map((entry) => fileItem(entry, "unstaged")) },
    { title: "Untracked", items: status.untracked.map((entry) => fileItem(entry, "untracked")) },
  ].filter((section) => section.items.length > 0);
  const tracking = status.upstream
    ? `${status.upstream}${status.ahead ? ` · ${status.ahead} to push` : ""}${status.behind ? ` · ${status.behind} to pull` : ""}`
    : "not pushed yet";
  const withDir = (action: Action): Action => ({
    ...action,
    args: { ...(action.args ?? {}), dir },
  });
  return {
    type: "stack",
    title: dir,
    children: [
      {
        type: "detail",
        fields: [
          {
            label: "Branch",
            value: status.branch ?? "detached HEAD",
            tone: status.branch ? "default" : "warn",
          },
          {
            label: "Upstream",
            value: tracking,
            tone: status.ahead || status.behind ? "accent" : "muted",
          },
        ],
        actions: (
          [
            { id: "diff", title: "Diff", shortcut: "d" },
            { id: "commit", title: "Commit", shortcut: "c", style: "primary" },
            { id: "push", title: "Push", shortcut: "p" },
            { id: "pull", title: "Pull", shortcut: "u" },
            { id: "log", title: "History", shortcut: "l" },
            { id: "branches", title: "Branches", shortcut: "b" },
            { id: "worktrees", title: "Worktrees", shortcut: "w" },
            { id: "choose", title: "Other repository", shortcut: "o" },
            { id: "refresh", title: "Refresh", shortcut: "r" },
          ] as Action[]
        ).map(withDir),
      },
      {
        type: "list",
        title: "Working tree",
        columns: [{ title: "File" }, { title: "Change", width: 12 }],
        sections: sections.map((section) => ({
          ...section,
          items: section.items.map((item) => ({ ...item, actions: item.actions?.map(withDir) })),
        })),
        empty: "Nothing to commit: the working tree is clean.",
      },
    ],
  };
}

const diffPage = defineView({
  id: "diff",
  title: (params) => (params.path ? `Diff: ${String(params.path)}` : "Diff"),
  placement: "page",
  render: (ctx, _state, params) =>
    guarded(async () => {
      const files = await gitFor(ctx).diffFiles(String(params.sandboxId), String(params.dir), {
        ...(params.staged ? { staged: true } : {}),
        ...(params.path ? { path: String(params.path) } : {}),
      });
      return {
        type: "diff",
        title: params.staged ? "Staged changes" : "Changes since the last commit",
        files,
        empty: params.path
          ? "No changes to tracked content in this file (an untracked file shows once it's staged)."
          : "No changes.",
      };
    }),
});

const commitForm = defineView({
  id: "commit",
  title: "Commit",
  placement: "page",
  initialState: { error: "" },
  render: (ctx, state, params) =>
    guarded(async () => {
      const status = await gitFor(ctx).statusOf(String(params.sandboxId), String(params.dir));
      const staged = status.staged.length;
      const all = staged + status.unstaged.length + status.untracked.length;
      return {
        type: "form",
        title: `Commit on ${status.branch ?? "detached HEAD"}`,
        fields: [
          {
            id: "message",
            label: "Message",
            kind: "multiline",
            required: true,
            placeholder: "What changed and why",
          },
          {
            id: "all",
            label: `Stage all changes first (${all} file${all === 1 ? "" : "s"})`,
            kind: "boolean",
            value: staged === 0,
            help: `${staged} file${staged === 1 ? " is" : "s are"} staged now.`,
          },
          { id: "push", label: "Push after committing", kind: "boolean", value: false },
        ],
        submit: { id: "save", title: "Commit", style: "primary" },
        ...(state.error ? { error: state.error } : {}),
      };
    }),
  onAction: {
    save: async (ctx, _state, args, params) => {
      const values = (args.values ?? {}) as Record<string, string | boolean>;
      const git = gitFor(ctx);
      try {
        const sha = await git.commit(
          String(params.sandboxId),
          String(params.dir),
          String(values.message ?? ""),
          {
            all: values.all === true,
          },
        );
        if (values.push === true) {
          try {
            await git.push(String(params.sandboxId), String(params.dir));
          } catch (error) {
            return {
              back: true,
              toast: {
                message: `Committed ${sha}, but the push failed: ${message(error)}`,
                tone: "warn",
              },
            };
          }
          return { back: true, toast: { message: `Committed ${sha} and pushed.`, tone: "ok" } };
        }
        return { back: true, toast: { message: `Committed ${sha}.`, tone: "ok" } };
      } catch (error) {
        if (error instanceof GitError) return { state: { error: error.message } };
        throw error;
      }
    },
  },
});

const logPage = defineView({
  id: "log",
  title: "History",
  placement: "page",
  render: (ctx, _state, params) =>
    guarded(async () => {
      const commits = await gitFor(ctx).log(String(params.sandboxId), String(params.dir));
      return {
        type: "list",
        title: "History",
        columns: [
          { title: "Commit" },
          { title: "Author", width: 16 },
          { title: "When", width: 16 },
        ],
        items: commits.map((commit) => ({
          id: commit.sha,
          title: commit.subject,
          subtitle: commit.short,
          cells: [commit.author, commit.when],
          ...(commit.refs
            ? {
                badges: commit.refs
                  .split(", ")
                  .slice(0, 3)
                  .map((ref) => ({ text: ref.replace(/^HEAD -> /, ""), tone: "accent" as const })),
              }
            : {}),
          actions: [{ id: "show", title: "Show", args: { sha: commit.sha } }],
        })),
        empty: "No commits yet.",
        filterPlaceholder: "Filter by message",
      };
    }),
  onAction: {
    show: (_ctx, _state, args, params) => ({
      navigate: { view: "show", params: repoParams(params, { sha: String(args.sha) }) },
    }),
  },
});

const showPage = defineView({
  id: "show",
  title: (params) => `Commit ${String(params.sha ?? "").slice(0, 8)}`,
  placement: "page",
  render: (ctx, _state, params) =>
    guarded(async () => {
      const { commit, files } = await gitFor(ctx).show(
        String(params.sandboxId),
        String(params.dir),
        String(params.sha),
      );
      return {
        type: "diff",
        title: commit
          ? `${commit.short} ${commit.subject} · ${commit.author}, ${commit.when}`
          : String(params.sha),
        files,
        empty: "This commit changes no files.",
      };
    }),
});

const branchesPage = defineView({
  id: "branches",
  title: "Branches",
  placement: "page",
  render: (ctx, _state, params) =>
    guarded(async () => {
      const branches = await gitFor(ctx).branches(String(params.sandboxId), String(params.dir));
      const item = (branch: (typeof branches)[number]): ListItem => ({
        id: branch.name,
        title: branch.name,
        subtitle: branch.subject,
        cells: [branch.track.replace(/[[\]]/g, ""), branch.when],
        ...(branch.current ? { badges: [{ text: "current", tone: "ok" as const }] } : {}),
        actions: branch.remote
          ? [{ id: "track", title: "Check out", args: { branch: branch.name } }]
          : [
              {
                id: "checkout",
                title: "Check out",
                args: { branch: branch.name },
                disabled: branch.current,
              },
              {
                id: "delete",
                title: "Delete",
                shortcut: "x",
                style: "destructive",
                args: { branch: branch.name },
                disabled: branch.current,
                confirm: {
                  title: `Delete the branch ${branch.name}?`,
                  body: "git refuses if it has commits that aren't merged anywhere.",
                  confirmLabel: "Delete",
                },
              },
            ],
      });
      return {
        type: "list",
        title: "Branches",
        columns: [
          { title: "Branch" },
          { title: "Tracking", width: 18 },
          { title: "Last commit", width: 16 },
        ],
        sections: [
          { title: "Local", items: branches.filter((b) => !b.remote).map(item) },
          { title: "Remote", items: branches.filter((b) => b.remote).map(item) },
        ].filter((section) => section.items.length > 0),
        empty: "No branches yet: make a first commit.",
        actions: [{ id: "new", title: "New branch", shortcut: "n", style: "primary" }],
      };
    }),
  onAction: {
    checkout: (ctx, _state, args, params) =>
      attempt(async () => {
        await gitFor(ctx).checkout(
          String(params.sandboxId),
          String(params.dir),
          String(args.branch),
        );
        return { toast: { message: `On ${String(args.branch)}.`, tone: "ok" } };
      }),
    track: (ctx, _state, args, params) =>
      attempt(async () => {
        // origin/feature → a local feature tracking it.
        const remote = String(args.branch);
        const local = remote.slice(remote.indexOf("/") + 1);
        await gitFor(ctx).checkout(String(params.sandboxId), String(params.dir), local);
        return { toast: { message: `On ${local}, tracking ${remote}.`, tone: "ok" } };
      }),
    delete: (ctx, _state, args, params) =>
      attempt(async () => {
        await gitFor(ctx).deleteBranch(
          String(params.sandboxId),
          String(params.dir),
          String(args.branch),
        );
        return { toast: { message: `Deleted ${String(args.branch)}.`, tone: "ok" } };
      }),
    new: (_ctx, _state, _args, params) => ({
      navigate: { view: "new-branch", params: repoParams(params) },
    }),
  },
});

const newBranch = defineView({
  id: "new-branch",
  title: "New branch",
  placement: "page",
  initialState: { error: "" },
  render: (_ctx, state) => ({
    type: "form",
    title: "New branch",
    fields: [
      { id: "name", label: "Name", kind: "text", required: true, placeholder: "feature/my-change" },
      {
        id: "from",
        label: "From",
        kind: "text",
        help: "A branch or commit; empty for the current one.",
      },
    ],
    submit: { id: "save", title: "Create and check out", style: "primary" },
    ...(state.error ? { error: state.error } : {}),
  }),
  onAction: {
    save: async (ctx, _state, args, params) => {
      const values = (args.values ?? {}) as Record<string, string>;
      try {
        await gitFor(ctx).checkout(
          String(params.sandboxId),
          String(params.dir),
          values.name ?? "",
          {
            create: true,
            ...(values.from ? { from: values.from } : {}),
          },
        );
        return { back: true, toast: { message: `On ${values.name}.`, tone: "ok" } };
      } catch (error) {
        if (error instanceof GitError) return { state: { error: error.message } };
        throw error;
      }
    },
  },
});

const worktreesPage = defineView({
  id: "worktrees",
  title: "Worktrees",
  placement: "page",
  render: (ctx, _state, params) =>
    guarded(async () => {
      const worktrees = await gitFor(ctx).worktrees(String(params.sandboxId), String(params.dir));
      return {
        type: "list",
        title: "Worktrees",
        note: "Coding agents can each work in a worktree of their own, so they don't step on each other's changes.",
        columns: [{ title: "Path" }, { title: "Branch", width: 24 }],
        items: worktrees.map((worktree) => ({
          id: worktree.path,
          title: worktree.path,
          cells: [worktree.branch ?? `detached ${worktree.head.slice(0, 8)}`],
          badges: [
            ...(worktree.main ? [{ text: "main", tone: "muted" as const }] : []),
            ...(worktree.locked ? [{ text: "locked", tone: "warn" as const }] : []),
          ],
          actions: [
            { id: "open", title: "Open", args: { path: worktree.path } },
            ...(worktree.main
              ? []
              : [
                  {
                    id: "remove",
                    title: "Remove",
                    shortcut: "x",
                    style: "destructive" as const,
                    args: { path: worktree.path },
                    confirm: {
                      title: `Remove the worktree at ${worktree.path}?`,
                      body: "Its folder is deleted; its branch and commits stay. git refuses if it has uncommitted changes.",
                      confirmLabel: "Remove",
                    },
                  },
                ]),
          ],
        })),
        actions: [{ id: "new", title: "New worktree", shortcut: "n", style: "primary" }],
      };
    }),
  onAction: {
    open: (_ctx, _state, args, params) => ({
      navigate: { view: "repo", params: repoParams({ ...params, dir: String(args.path) }) },
    }),
    remove: (ctx, _state, args, params) =>
      attempt(async () => {
        await gitFor(ctx).removeWorktree(
          String(params.sandboxId),
          String(params.dir),
          String(args.path),
        );
        return { toast: { message: "Worktree removed.", tone: "ok" } };
      }),
    new: (_ctx, _state, _args, params) => ({
      navigate: { view: "new-worktree", params: repoParams(params) },
    }),
  },
});

const newWorktree = defineView({
  id: "new-worktree",
  title: "New worktree",
  placement: "page",
  initialState: { error: "" },
  render: (_ctx, state, params) => ({
    type: "form",
    title: "New worktree",
    fields: [
      {
        id: "branch",
        label: "New branch",
        kind: "text",
        required: true,
        placeholder: "fix/flaky-test",
      },
      {
        id: "path",
        label: "Path",
        kind: "text",
        value: `${String(params.dir).replace(/\/[^/]*$/, "")}/`,
        required: true,
      },
    ],
    submit: { id: "save", title: "Create", style: "primary" },
    ...(state.error ? { error: state.error } : {}),
  }),
  onAction: {
    save: async (ctx, _state, args, params) => {
      const values = (args.values ?? {}) as Record<string, string>;
      try {
        await gitFor(ctx).addWorktree(
          String(params.sandboxId),
          String(params.dir),
          values.path ?? "",
          values.branch ?? "",
        );
        return {
          back: true,
          toast: { message: `Created a worktree at ${values.path}.`, tone: "ok" },
        };
      } catch (error) {
        if (error instanceof GitError) return { state: { error: error.message } };
        throw error;
      }
    },
  },
});

/** One repository as a page: for worktrees, and for other plugins to link to. */
const repoPage = defineView({
  id: "repo",
  title: (params) => String(params.dir ?? "Repository"),
  placement: "page",
  refreshEvery: 10_000,
  render: (ctx, _state, params) =>
    guarded(() => renderRepo(ctx, String(params.sandboxId), String(params.dir))),
  onAction: tab.onAction as never,
});

export default definePlugin({
  settings: {
    authorName: {
      type: "string",
      label: "Commit author name",
      help: "Used for commits made from lewdev when the sandbox's git has no user.name.",
    },
    authorEmail: { type: "string", label: "Commit author email" },
  },
  views: [
    tab,
    diffPage,
    commitForm,
    logPage,
    showPage,
    branchesPage,
    newBranch,
    worktreesPage,
    newWorktree,
    repoPage,
  ],
  services: { git: (ctx) => gitFor(ctx) },
  commands: [
    {
      name: "status",
      summary: "Show a repository's status in a sandbox",
      usage: "status <sandbox> <dir>",
      run: async (ctx, argv, io) => {
        const [sandboxId, dir] = argv;
        if (!sandboxId || !dir) {
          io.stderr("Usage: status <sandbox> <dir>\n");
          return 2;
        }
        try {
          const status = await gitFor(ctx).statusOf(sandboxId, dir);
          io.stdout(
            `On ${status.branch ?? "detached HEAD"}${status.upstream ? ` (${status.upstream}, +${status.ahead}/-${status.behind})` : ""}\n`,
          );
          for (const entry of status.staged) io.stdout(`staged    ${entry.index} ${entry.path}\n`);
          for (const entry of status.unstaged)
            io.stdout(`changed   ${entry.worktree} ${entry.path}\n`);
          for (const entry of status.untracked) io.stdout(`untracked   ${entry.path}\n`);
          for (const entry of status.conflicted) io.stdout(`conflict  ${entry.path}\n`);
          return 0;
        } catch (error) {
          io.stderr(`${message(error)}\n`);
          return 1;
        }
      },
    },
  ],
});
