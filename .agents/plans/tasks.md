# Tasks

> Status: Draft · Phase 7 · Plugin: `tasks` · Updated: 2026-12-13

Tasks with projects and tags, which you can assign to a sandbox and hand to an agent, and which agents
in a sandbox can read, update and create. The host keeps them (D11); sandboxes get a snapshot of
what's theirs and an outbox for changes ([sandbox-companion.md](sandbox-companion.md)).

## Model

```ts
interface Project {
  id: string; // ULID
  key: string; // "WEB", unique per profile, used in task numbers
  name: string;
  repo?: string; // git URL, for "create a sandbox for this project" and git integration
  defaultSandbox?: string;
  archived: boolean;
}

interface Task {
  id: string; // ULID, made by whoever creates it (host or sandbox), so offline creation never collides
  number?: number; // per project, assigned by the host when it first sees the task: WEB-14
  projectId?: string; // optional: an inbox of unfiled tasks is fine
  parentId?: string; // subtasks
  title: string;
  body: string; // markdown
  status: "backlog" | "todo" | "in_progress" | "in_review" | "done" | "cancelled";
  priority: "none" | "low" | "medium" | "high" | "urgent";
  tags: string[]; // free-form; colours in a tags table
  sandboxId?: string; // assigned sandbox
  conversationId?: string; // the agent conversation working on it, if any
  links: { kind: "branch" | "commit" | "pr" | "url"; value: string }[];
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
}

type Actor =
  | { kind: "user" }
  | { kind: "agent"; sandboxId: string; conversationId?: string; agent: string };
```

Every change is also an **activity entry** (`task_id`, `actor`, `field`, `from`, `to`, `at`) and
comments are activity entries with a body. The task page shows them as one timeline, so you can see
what an agent changed and when.

## Storage

- `ctx.storage`: SQLite through `bun:sqlite`, one database per profile in
  `<config-dir>/plugin-data/tasks/<profile>/tasks.db`, `0600`, WAL mode, so a running TUI and `serve`
  can share it.
- Behind a `TaskStore` interface, so a server-backed store can replace it for multi-user `serve` or
  for syncing between machines.
- **Changes are operations** (`{ opId, taskId, actor, set: { field: value }, at }`), applied idempotently
  by `opId`. Concurrent edits are last-writer-wins per field by `at`. That's enough for one person and
  their agents; a merge rule for `body` can wait.

## Views

- **Home tab "Tasks":** a list grouped by status, filtered by project, tag, sandbox and "created by
  agents". Keys: `n` new, `enter` open, `s` status, `a` assign, `r` run with agent, `t` tags, `/` filter.
- **Sandbox tab "Tasks":** the tasks assigned to this sandbox, plus "Suggested by agents here": tasks
  agents created in it that are still in `backlog`.
- **Task page:** a `DetailView` (fields, body) over the timeline, with actions: edit, change status,
  assign, run with agent, open conversation, open branch (git), delete (confirm).
- **Projects:** a list and a form; deleting a project with tasks asks whether to move or delete them.
- **Later:** a web-only board (kanban) through the escape hatch in [views.md](views.md#escape-hatch-later).

## CLI

```sh
lewdev tasks ls [--project WEB] [--tag ci] [--sandbox web-api] [--status todo]
lewdev tasks add "Fix flaky auth test" --project WEB --tag ci --tag bug
lewdev tasks show WEB-14 | edit WEB-14 | done WEB-14 | assign WEB-14 web-api
lewdev tasks run WEB-14 --agent claude-code
lewdev tasks projects ls | add WEB "Web app"
```

## Tasks and sandboxes

- **Assigning** a task to a sandbox sets `sandboxId`. On each connection (and on change while
  connected), the plugin writes the sandbox's snapshot to `/root/.lewdev/cache/tasks/assigned.json`:
  its open tasks, their projects and the tag list, with `synced_at`.
- **Deleting a sandbox** unassigns its tasks (`sandbox.deleted` hook); tasks in progress go back to
  `todo` with an activity entry saying why.

## Agent tools

Registered as `agentTools` ([sandbox-companion.md](sandbox-companion.md#agent-tools)):

| Tool           | Offline | Does                                                                                                                                       |
| -------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `task_list`    | `cache` | Tasks assigned to this sandbox (or a filter, when connected)                                                                               |
| `task_get`     | `cache` | One task with its body and recent activity                                                                                                 |
| `task_create`  | `queue` | A new task: `title`, `body`, `tags`, `project` (by key), `parent`. Lands in `backlog` unless `status` is given, with `createdBy` the agent |
| `task_update`  | `queue` | Status, tags, body, links (a branch, a PR)                                                                                                 |
| `task_comment` | `queue` | A comment on the timeline                                                                                                                  |

- **Guardrails:** agents can't delete tasks, can't change tasks in other projects than the ones assigned
  to their sandbox unless the user turns that on, and can't set `done` on a task they're running
  (they set `in_review`; you set `done`). Created tasks are tagged `agent` so they're easy to filter.
- **Instructions:** a conversation started for a task gets a short system prompt addition: your task
  is WEB-14; use `task_update` to report progress; create follow-up tasks with `task_create` instead
  of doing unrelated work.
- **Offline:** queued calls come back with `{ queued: true, id }` and a ULID, so an agent can create a
  subtask of the task it just created. On reconnect the outbox is applied in order and numbers are
  assigned.

## Running a task with an agent

```
"Run with agent" on WEB-14
  → pick sandbox (the assigned one by default) and agent; optional worktree on branch web-14-fix-flaky-auth
  → agents.start(sandbox, { agent, task: WEB-14, prompt: title + body, instructions })
  → task: status in_progress, conversationId set, activity "started a claude-code conversation"
  … agent works, calls task_comment / task_create as it goes …
turn.finished (the conversation's first turn)
  → completed: status in_review, the run's final message as a comment, branch link if a worktree was used
  → failed or cancelled: back to todo, with the reason
```

Several tasks can run in one sandbox at once, each in its own worktree, once git's worktree support
lands.

## Open questions

1. **Across machines.** One SQLite file on one machine. Proposal: keep it local until multi-user `serve`,
   which becomes the store; meanwhile `lewdev tasks export|import`. The alternative is a "home"
   sandbox that holds the database and that every lewdev syncs with over the channel. Worth it now?
2. **GitHub Issues.** Import or two-way sync with a repo's issues, later, through the git plugin?
3. **Agents creating tasks in other sandboxes' projects:** off by default (above). Is a per-project
   setting enough?
