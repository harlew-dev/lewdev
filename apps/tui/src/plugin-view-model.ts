import {
  type Action,
  fieldVisible,
  type FormField,
  type FormValues,
  type FormView,
  type ListItem,
  listItems,
  type View,
} from "@lewdev/plugin-api";

/** Something the cursor can rest on in a rendered view. */
export type Selectable =
  | { kind: "item"; key: string; item: ListItem }
  | { kind: "action"; key: string; action: Action }
  | { kind: "field"; key: string; field: FormField }
  | { kind: "submit"; key: string; action: Action }
  | { kind: "option"; key: string; action: Action }
  | { kind: "prompt"; key: string; action: Action };

function actionKeys(prefix: string, actions: Action[] | undefined): Selectable[] {
  return (actions ?? []).map((action, index) => ({
    kind: "action" as const,
    key: `${prefix}-action-${index}-${action.id}`,
    action,
  }));
}

/** The cursor stops of a view, in reading order; form fields hidden by `when` are skipped. */
export function selectables(tree: View, prefix = "v", values: FormValues = {}): Selectable[] {
  switch (tree.type) {
    case "list":
      return [
        ...listItems(tree).map((item) => ({
          kind: "item" as const,
          key: `${prefix}-item-${item.id}`,
          item,
        })),
        ...actionKeys(prefix, tree.actions),
      ];
    case "form":
      return [
        ...tree.fields
          .filter((field) => fieldVisible(field, values))
          .map((field) => ({
            kind: "field" as const,
            key: `${prefix}-field-${field.id}`,
            field,
          })),
        { kind: "submit" as const, key: `${prefix}-submit`, action: tree.submit },
        ...actionKeys(prefix, tree.actions),
      ];
    case "transcript": {
      const out: Selectable[] = [];
      for (const entry of tree.entries) {
        if (
          (entry.kind === "approval" || entry.kind === "question") &&
          entry.answer === undefined
        ) {
          entry.options.forEach((action, index) => {
            out.push({ kind: "option", key: `${prefix}-opt-${entry.id}-${index}`, action });
          });
        }
      }
      if (tree.prompt) {
        out.push({ kind: "prompt", key: `${prefix}-prompt`, action: tree.prompt.action });
      }
      return [...out, ...actionKeys(prefix, tree.actions)];
    }
    case "stack":
      return tree.children.flatMap((child, index) =>
        selectables(child, `${prefix}${index}`, values),
      );
    case "terminal":
      return [];
    default:
      return actionKeys(prefix, tree.actions);
  }
}

/** Normalised key name, e.g. "n", "ctrl+r", "enter". */
export function matchesShortcut(action: Action, pressed: string): boolean {
  return action.shortcut !== undefined && action.shortcut.toLowerCase() === pressed;
}

/**
 * The action a key triggers: the selected row's own actions first, then the
 * view's. Disabled actions still match so the user hears why.
 */
export function shortcutAction(
  tree: View,
  selected: Selectable | undefined,
  pressed: string,
): Action | undefined {
  if (selected?.kind === "item") {
    const own = selected.item.actions?.find((action) => matchesShortcut(action, pressed));
    if (own) return own;
  }
  const scan = (view: View): Action | undefined => {
    if (view.type === "stack") {
      for (const child of view.children) {
        const found = scan(child);
        if (found) return found;
      }
      return undefined;
    }
    if (view.type === "terminal") return undefined;
    return view.actions?.find((action) => matchesShortcut(action, pressed));
  };
  return scan(tree);
}

export function initialFormValues(form: FormView): FormValues {
  const values: FormValues = {};
  for (const field of form.fields) {
    switch (field.kind) {
      case "boolean":
        values[field.id] = field.value ?? false;
        break;
      case "tags":
        values[field.id] = field.value ?? [];
        break;
      case "select":
        values[field.id] = field.value ?? field.options[0]?.value ?? "";
        break;
      default:
        values[field.id] = field.value ?? "";
    }
  }
  return values;
}

/** The form views in a tree (a stack may hold one). */
export function formOf(tree: View | null): FormView | null {
  if (!tree) return null;
  if (tree.type === "form") return tree;
  if (tree.type === "stack") {
    for (const child of tree.children) {
      const found = formOf(child);
      if (found) return found;
    }
  }
  return null;
}

/** Shown fields whose required value is empty, by label. */
export function missingRequired(form: FormView, values: FormValues): string[] {
  return form.fields
    .filter((field) => field.required && fieldVisible(field, values))
    .filter((field) => {
      const value = values[field.id];
      return value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
    })
    .map((field) => field.label);
}

/** Splits a comma-separated tags entry into clean tags. */
export function parseTags(text: string): string[] {
  return [
    ...new Set(
      text
        .split(",")
        .map((tag) => tag.trim().toLowerCase())
        .filter((tag) => tag !== ""),
    ),
  ];
}

export function isTextField(field: FormField): boolean {
  return (
    field.kind === "text" ||
    field.kind === "multiline" ||
    field.kind === "secret" ||
    field.kind === "url" ||
    field.kind === "tags"
  );
}

/** Cycles a select's value. */
export function cycleSelect(field: FormField, current: string, delta: number): string {
  if (field.kind !== "select" || field.options.length === 0) return current;
  const index = field.options.findIndex((option) => option.value === current);
  const next = (Math.max(index, 0) + delta + field.options.length) % field.options.length;
  return field.options[next]?.value ?? current;
}

/** Splits a unified diff into lines with a kind for colouring. */
export function diffLines(
  patch: string,
): { kind: "add" | "del" | "hunk" | "meta" | "ctx"; text: string }[] {
  return patch.split("\n").map((text) => {
    if (
      text.startsWith("+++") ||
      text.startsWith("---") ||
      text.startsWith("diff ") ||
      text.startsWith("index ")
    ) {
      return { kind: "meta" as const, text };
    }
    if (text.startsWith("@@")) return { kind: "hunk" as const, text };
    if (text.startsWith("+")) return { kind: "add" as const, text };
    if (text.startsWith("-")) return { kind: "del" as const, text };
    return { kind: "ctx" as const, text };
  });
}
