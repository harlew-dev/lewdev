/**
 * The view schema. Plugins describe their UI as data; the TUI and the web UI
 * each render it. Everything here is JSON-serializable.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** Semantic colour only; each renderer maps it to its own theme. */
export type Tone = "default" | "muted" | "accent" | "ok" | "warn" | "error" | "running";

export interface Confirm {
  title: string;
  body: string;
  confirmLabel?: string;
}

export interface Action {
  /** Handled by the view's `onAction[id]`, else by a plugin-level action with this id. */
  id: string;
  title: string;
  args?: JsonObject;
  /** A single key such as "n", or "ctrl+r". The TUI binds it; the web shows it. */
  shortcut?: string;
  style?: "default" | "primary" | "destructive";
  /** Required for destructive actions: the host refuses them without one. */
  confirm?: Confirm;
  description?: string;
  disabled?: boolean;
}

export interface Badge {
  text: string;
  tone?: Tone;
}

export interface ListColumn {
  title: string;
  width?: number;
}

export interface ListItem {
  id: string;
  title: string;
  subtitle?: string;
  /** Extra cells after the title, matching `ListView.columns` after the first. */
  cells?: string[];
  badges?: Badge[];
  tone?: Tone;
  /** The first action runs on enter. */
  actions?: Action[];
}

export interface ListSection {
  title: string;
  items: ListItem[];
}

export interface ListView {
  type: "list";
  title?: string;
  columns?: ListColumn[];
  items?: ListItem[];
  sections?: ListSection[];
  empty?: string;
  filterPlaceholder?: string;
  actions?: Action[];
  note?: string;
}

export interface DetailField {
  label: string;
  value: string;
  tone?: Tone;
}

export interface DetailView {
  type: "detail";
  title?: string;
  fields?: DetailField[];
  /** Plain text with light markdown: renderers show it as wrapped text. */
  markdown?: string;
  actions?: Action[];
}

/**
 * Shows a field only while other fields hold these values: every entry must
 * match, and an array value matches any of its values. Renderers apply it as
 * the user types, so a form can switch inputs without a round trip.
 */
export type FieldCondition = Record<string, string | boolean | string[]>;

interface FieldBase {
  id: string;
  label: string;
  help?: string;
  required?: boolean;
  /** A condition, or a list of them of which any may hold. */
  when?: FieldCondition | FieldCondition[];
}

export type FormField =
  | (FieldBase & {
      kind: "text" | "multiline" | "secret" | "url";
      value?: string;
      placeholder?: string;
    })
  | (FieldBase & { kind: "select"; options: { value: string; label: string }[]; value?: string })
  | (FieldBase & { kind: "boolean"; value?: boolean })
  | (FieldBase & { kind: "tags"; value?: string[]; suggestions?: string[] });

export type FormValues = Record<string, string | boolean | string[]>;

export interface FormView {
  type: "form";
  title?: string;
  fields: FormField[];
  /** Runs with `args.values` set to the form's values. */
  submit: Action;
  error?: string;
  actions?: Action[];
}

export interface LogView {
  type: "log";
  title?: string;
  lines: string[];
  follow?: boolean;
  actions?: Action[];
}

export interface TerminalView {
  type: "terminal";
  title?: string;
  sandboxId: string;
  sessionId: string;
}

export interface ToolCallEntry {
  kind: "tool";
  id: string;
  title: string;
  status: "pending" | "in_progress" | "completed" | "failed" | "unreported";
  toolKind?: string;
  detail?: string;
  diff?: { path: string; patch: string }[];
}

export type TranscriptEntry =
  | { kind: "user"; id: string; text: string; at?: string }
  | { kind: "agent"; id: string; text: string }
  | { kind: "reasoning"; id: string; text: string }
  | ToolCallEntry
  | { kind: "plan"; id: string; entries: { content: string; status: string }[] }
  | {
      kind: "approval";
      id: string;
      title: string;
      /** Options become actions; answered approvals show their answer. */
      options: Action[];
      answer?: string;
    }
  | { kind: "question"; id: string; text: string; options: Action[]; answer?: string }
  | { kind: "notice"; id: string; text: string; tone?: Tone };

export interface TranscriptView {
  type: "transcript";
  title?: string;
  status?: Badge;
  entries: TranscriptEntry[];
  /** A prompt box; submitting runs the action with `args.text`. */
  prompt?: { placeholder: string; action: Action };
  actions?: Action[];
}

export interface DiffFile {
  path: string;
  /** Unified diff text for this file. */
  patch: string;
}

export interface DiffView {
  type: "diff";
  title?: string;
  files: DiffFile[];
  empty?: string;
  actions?: Action[];
}

export interface MessageView {
  type: "message";
  title: string;
  body?: string;
  tone?: Tone;
  actions?: Action[];
}

export interface StackView {
  type: "stack";
  title?: string;
  children: View[];
}

export type View =
  | ListView
  | DetailView
  | FormView
  | LogView
  | TerminalView
  | TranscriptView
  | DiffView
  | MessageView
  | StackView;

export type ViewType = View["type"];

/** Every action a view tree exposes, in reading order. */
export function collectActions(view: View): Action[] {
  const out: Action[] = [];
  const add = (actions: Action[] | undefined) => {
    if (actions) out.push(...actions);
  };
  switch (view.type) {
    case "list":
      for (const item of view.items ?? []) add(item.actions);
      for (const section of view.sections ?? []) {
        for (const item of section.items) add(item.actions);
      }
      add(view.actions);
      break;
    case "detail":
    case "log":
    case "diff":
    case "message":
      add(view.actions);
      break;
    case "form":
      out.push(view.submit);
      add(view.actions);
      break;
    case "transcript":
      for (const entry of view.entries) {
        if (entry.kind === "approval" || entry.kind === "question") add(entry.options);
      }
      if (view.prompt) out.push(view.prompt.action);
      add(view.actions);
      break;
    case "stack":
      for (const child of view.children) out.push(...collectActions(child));
      break;
    case "terminal":
      break;
  }
  return out;
}

/** Whether a form field shows with these values; see `FieldCondition`. */
export function fieldVisible(field: FormField, values: FormValues): boolean {
  if (!field.when) return true;
  const holds = (condition: FieldCondition) =>
    Object.entries(condition).every(([id, expected]) => {
      const value = values[id];
      if (Array.isArray(expected)) return typeof value === "string" && expected.includes(value);
      return value === expected;
    });
  return Array.isArray(field.when) ? field.when.some(holds) : holds(field.when);
}

/** The fields of a form that show with these values, in order. */
export function visibleFields(form: FormView, values: FormValues): FormField[] {
  return form.fields.filter((field) => fieldVisible(field, values));
}

/** The items of a list view, flattened across sections. */
export function listItems(view: ListView): ListItem[] {
  return [...(view.items ?? []), ...(view.sections ?? []).flatMap((section) => section.items)];
}

/** Small builders so plugin code reads well. They only add `type`. */
export const view = {
  list: (v: Omit<ListView, "type">): ListView => ({ type: "list", ...v }),
  detail: (v: Omit<DetailView, "type">): DetailView => ({ type: "detail", ...v }),
  form: (v: Omit<FormView, "type">): FormView => ({ type: "form", ...v }),
  log: (v: Omit<LogView, "type">): LogView => ({ type: "log", ...v }),
  terminal: (v: Omit<TerminalView, "type">): TerminalView => ({ type: "terminal", ...v }),
  transcript: (v: Omit<TranscriptView, "type">): TranscriptView => ({ type: "transcript", ...v }),
  diff: (v: Omit<DiffView, "type">): DiffView => ({ type: "diff", ...v }),
  message: (v: Omit<MessageView, "type">): MessageView => ({ type: "message", ...v }),
  stack: (v: Omit<StackView, "type">): StackView => ({ type: "stack", ...v }),
};
