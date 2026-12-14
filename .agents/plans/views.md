# Views

> Status: Draft · Phases 2 and 3 · Updated: 2026-12-13

Plugins describe UI as data (D1). The host runs a plugin's `render`, gets a view tree, and hands it to
whichever frontend is showing it: the TUI in-process, the web over a WebSocket. Actions come back as
`{ actionId, args }` and run on the host. Neither renderer ever runs plugin code, and the browser
never sees a secret.

## The schema

The types live in `@lewdev/plugin-api` and are shared by `apps/tui` and `apps/web`.

```ts
type View =
  | ListView // rows with columns, sections, a filter box, per-row actions, empty state
  | DetailView // markdown body and/or label-value fields (with copy), actions
  | FormView // fields → a submit action; validation messages from the plugin
  | LogView // a stream: lines appended, follow mode, search
  | TerminalView // a PTY session id; both renderers already have a terminal
  | TranscriptView // an agent conversation: messages, tool calls, approvals, questions
  | DiffView // unified diff, per file, collapsible
  | StackView // a few children top to bottom (header + list, say); no free layout
  | MessageView; // loading, empty, error, with a retry action

interface Action {
  id: string; // plugin-scoped
  title: string;
  args?: Json;
  shortcut?: string; // "n", "ctrl+r"; the TUI binds it, the web shows it
  style?: "default" | "primary" | "destructive";
  confirm?: { title: string; body: string; confirmLabel?: string }; // required for destructive
}

type Field =
  | {
      kind: "text" | "multiline" | "secret" | "url";
      id: string;
      label: string;
      value?: string;
      required?: boolean;
    }
  | {
      kind: "select" | "multiselect";
      id: string;
      label: string;
      options: { value: string; label: string }[];
    }
  | { kind: "boolean"; id: string; label: string; value?: boolean }
  | { kind: "tags"; id: string; label: string; suggestions?: string[] };
```

Rules that keep both renderers honest:

- **No pixels, no colours.** Semantic only: `style`, `status` badges (`ok`, `warn`, `error`,
  `running`, `idle`), `muted`. The TUI maps them to `theme.ts`; the web to its CSS.
- **Everything works from the keyboard.** Every action is reachable from the action menu, so a view
  that works in the TUI works in the web, never only the other way round.
- **A destructive action without `confirm` is refused** by the host when the plugin registers it
  (AGENTS.md: destructive actions sit behind a confirmation).
- **Streams are references.** `LogView`, `TerminalView` and `TranscriptView` name a stream
  (`{ kind: "session", sandbox, id }`, `{ kind: "plugin", id }`); the renderer subscribes. Bulk data
  never travels inside a render.

## The runtime

```ts
sandboxTabs: [{
  id: "tasks",
  title: "Tasks",
  initialState: { filter: "open" },
  render: async (ctx, state, { sandbox }) => view.list({ … }),
  onAction: { "set-filter": (ctx, state, args) => ({ ...state, filter: args.filter }) },
}]
```

- **State is per open view,** owned by the host, JSON-serializable. An action returns new state, and
  the host renders again.
- **Re-render triggers:** state changes, `ctx.events` the view subscribed to (a task changed, a run
  ended), and an optional `refreshEvery` for polled data.
- **Transport:** for v1 the host sends the whole tree after each render (views are small). A JSON
  patch is an optimisation for later.
- **Loading and errors:** a render that takes over 150 ms shows the last tree with a spinner; a
  render that throws shows a `MessageView` with the error and Retry.

## Renderers

| Primitive  | TUI (`apps/tui`)                                                         | Web (`apps/web`)                  |
| ---------- | ------------------------------------------------------------------------ | --------------------------------- |
| List       | `list-view.ts` and `list-columns.ts`                                     | Table with keyboard row selection |
| Detail     | The details screen's layout                                              | Definition list + markdown        |
| Form       | Generalised from `create-form.ts` and friends                            | Native form controls              |
| Log        | Session log screen                                                       | Virtualised log, follow toggle    |
| Terminal   | Existing embedded terminal                                               | xterm.js                          |
| Transcript | New: scrolling messages, collapsible tool calls, inline approval prompts | Chat-style                        |
| Diff       | New: coloured unified diff                                               | Side-by-side or unified           |
| Confirm    | Existing confirmation screens                                            | Modal                             |

## Built-in pages

Today's screens are hand-written TSX. Two options for each:

- **Move it onto the view schema** (lists, details, forms, confirmations): the web gets it free, and
  the schema gets tested by real pages. Good candidates: ports, custom domains, snapshots, audit
  log, network limits, sessions, account.
- **Keep it bespoke in both renderers:** the terminal, the file browser, the create-sandbox flow if
  it outgrows forms.

Decided 2026-12-14: **the web UI clones the whole TUI.** Every built-in page reaches the web, either
on the view schema or bespoke in both renderers (terminal, file browser). New pages use the schema by
default.

## Escape hatch (later)

A plugin can ship a web-only panel: an `assets/panel.js` web component, served by `serve` under
`/plugins/<id>/`, that talks to its plugin over the same WebSocket. In the TUI, its tab shows a
`DetailView` with "Open in web UI". This is for things the schema can't do (a kanban board with
drag and drop, a chart) and is not part of v1.
