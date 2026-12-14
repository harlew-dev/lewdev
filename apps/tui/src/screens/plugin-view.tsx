import type { KeyEvent, ScrollBoxRenderable } from "@opentui/core";
import { decodePasteBytes } from "@opentui/core";
import { useKeyboard, usePaste } from "@opentui/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  type ActionOutcome,
  type NavigateOutcome,
  type PluginHost,
  ViewSession,
  type ViewSnapshot,
} from "@lewdev/host";
import type {
  Action,
  Badge,
  FormField,
  FormValues,
  JsonObject,
  ListItem,
  TerminalTarget,
  Tone,
  TranscriptEntry,
  View,
  ViewParams,
} from "@lewdev/plugin-api";
import { visibleFields } from "@lewdev/plugin-api";

import { type ActionHint, actionKey } from "../actions";
import { HomeTabs } from "../components";
import {
  cycleSelect,
  diffLines,
  formOf,
  initialFormValues,
  isTextField,
  missingRequired,
  parseTags,
  type Selectable,
  selectables,
  shortcutAction,
} from "../plugin-view-model";
import { colors, tints } from "../theme";

export interface PluginViewScreenProps {
  host: PluginHost;
  pluginId: string;
  viewId: string;
  params: ViewParams;
  /** Set for home tabs: the key of this tab in the tab bar. */
  homeTabKey?: string;
  onBack(): void;
  onNavigate(target: NavigateOutcome): void;
  onTerminal(target: TerminalTarget): void;
  /** Close every page and show the Sandboxes list. */
  onHome(): void;
  /** Show this sandbox's page in place of every open page. */
  onOpenSandbox(sandboxId: string): void;
  /** Switch to this saved profile (built-in pages only). */
  onSwitchProfile(name: string): void;
  onToast(kind: "success" | "error" | "info", message: string): void;
  onQuit(): void;
  onHints(hints: ActionHint[]): void;
  /** For home tabs: tab/shift+tab (delta) or a digit (index). */
  onHomeTab?(move: { delta: number } | { index: number }): void;
}

export function toneColor(tone: Tone | undefined): string {
  switch (tone) {
    case "muted":
      return colors.muted;
    case "accent":
    case "running":
      return colors.accent;
    case "ok":
      return colors.success;
    case "warn":
      return colors.warning;
    case "error":
      return colors.error;
    default:
      return colors.text;
  }
}

function toneTint(tone: Tone | undefined): string {
  switch (tone) {
    case "ok":
      return tints.success;
    case "warn":
      return tints.warning;
    case "error":
      return tints.error;
    case "accent":
    case "running":
      return tints.info;
    default:
      return tints.muted;
  }
}

function toastKind(tone: Tone): "success" | "error" | "info" {
  return tone === "ok" ? "success" : tone === "error" ? "error" : "info";
}

function printable(key: KeyEvent): string | null {
  if (key.ctrl || key.meta) return null;
  if (key.name === "space") return " ";
  const sequence = key.sequence;
  if ([...sequence].length === 1) {
    const code = sequence.codePointAt(0) ?? 0;
    if (code >= 32 && code !== 127) return sequence;
  }
  return null;
}

function dropLast(value: string): string {
  return [...value].slice(0, -1).join("");
}

function BadgeView({ badge }: { badge: Badge }) {
  return (
    <box backgroundColor={toneTint(badge.tone)} paddingLeft={1} paddingRight={1} flexShrink={0}>
      <text fg={toneColor(badge.tone)} wrapMode="none">
        {badge.text}
      </text>
    </box>
  );
}

function ActionButton({ action, selected }: { action: Action; selected: boolean }) {
  const color = action.disabled
    ? colors.muted
    : action.style === "destructive"
      ? colors.error
      : action.style === "primary"
        ? colors.accent
        : colors.text;
  return (
    <box
      flexDirection="row"
      backgroundColor={selected ? colors.selection : undefined}
      paddingLeft={1}
    >
      <text fg={selected ? colors.accent : colors.muted} wrapMode="none">
        {selected ? "› " : "  "}
      </text>
      <text fg={color} wrapMode="none">
        {action.title}
      </text>
      {action.shortcut ? (
        <text fg={colors.muted} wrapMode="none">
          {"  "}
          {action.shortcut}
        </text>
      ) : null}
    </box>
  );
}

function ItemRow({
  item,
  selected,
  columns,
}: {
  item: ListItem;
  selected: boolean;
  columns: number[];
}) {
  const titleWidth = columns[0];
  return (
    <box
      id={`row-${item.id}`}
      flexDirection="row"
      gap={1}
      backgroundColor={selected ? colors.selection : undefined}
      paddingLeft={1}
      flexShrink={0}
    >
      <text fg={selected ? colors.accent : colors.muted} wrapMode="none">
        {selected ? "›" : " "}
      </text>
      <box width={titleWidth} flexShrink={titleWidth ? 0 : 1} flexDirection="row" gap={1}>
        <text fg={toneColor(item.tone)} wrapMode="none">
          {item.title}
        </text>
        {item.subtitle ? (
          <text fg={colors.muted} wrapMode="none">
            {item.subtitle}
          </text>
        ) : null}
      </box>
      {(item.cells ?? []).map((cell, index) => (
        <box key={`${item.id}-c${String(index)}`} width={columns[index + 1]} flexShrink={0}>
          <text fg={colors.muted} wrapMode="none">
            {cell}
          </text>
        </box>
      ))}
      {(item.badges ?? []).map((badge) => (
        <BadgeView key={`${item.id}-${badge.text}`} badge={badge} />
      ))}
    </box>
  );
}

function fieldDisplay(
  field: FormField,
  value: FormValues[string] | undefined,
  editing: boolean,
): string {
  const cursor = editing ? "▏" : "";
  switch (field.kind) {
    case "boolean":
      return value === true ? "[x] yes" : "[ ] no";
    case "select": {
      const option = field.options.find((entry) => entry.value === value);
      return `‹ ${option?.label ?? String(value ?? "")} ›`;
    }
    case "secret":
      return `${"•".repeat([...String(value ?? "")].length)}${cursor}`;
    case "tags":
      return `${Array.isArray(value) ? value.join(", ") : String(value ?? "")}${cursor}`;
    default:
      return `${String(value ?? "")}${cursor}`;
  }
}

function transcriptColor(entry: TranscriptEntry): string {
  switch (entry.kind) {
    case "user":
      return colors.accent;
    case "reasoning":
      return colors.muted;
    case "notice":
      return toneColor(entry.tone);
    default:
      return colors.text;
  }
}

function toolStatusColor(status: string): string {
  switch (status) {
    case "completed":
      return colors.success;
    case "failed":
      return colors.error;
    case "in_progress":
    case "pending":
      return colors.accent;
    default:
      return colors.muted;
  }
}

interface RenderState {
  selectedKey: string | null;
  values: FormValues;
  editingField: string | null;
  tagDrafts: Record<string, string>;
  prompt: string;
}

function ViewBody({ tree, state }: { tree: View; state: RenderState }) {
  const selected = state.selectedKey;
  switch (tree.type) {
    case "list": {
      const columns = (tree.columns ?? []).map((column) => column.width ?? 0);
      const all = [...(tree.items ?? []).map((item) => ({ section: null as string | null, item }))];
      for (const section of tree.sections ?? []) {
        for (const item of section.items) all.push({ section: section.title, item });
      }
      let lastSection: string | null = null;
      return (
        <box flexDirection="column" flexShrink={0}>
          {tree.note ? <text fg={colors.muted}>{tree.note}</text> : null}
          {tree.columns && tree.columns.length > 0 ? (
            <box flexDirection="row" gap={1} paddingLeft={3}>
              {tree.columns.map((column) => (
                <box key={column.title} width={column.width} flexShrink={column.width ? 0 : 1}>
                  <text fg={colors.muted} wrapMode="none">
                    {column.title}
                  </text>
                </box>
              ))}
            </box>
          ) : null}
          {all.length === 0 ? (
            <text fg={colors.muted}>{tree.empty ?? "Nothing here yet."}</text>
          ) : (
            all.map(({ section, item }) => {
              const header = section !== null && section !== lastSection ? section : null;
              lastSection = section;
              return (
                <box key={`${section ?? ""}/${item.id}`} flexDirection="column" flexShrink={0}>
                  {header ? (
                    <box paddingTop={1}>
                      <text fg={colors.muted}>{header}</text>
                    </box>
                  ) : null}
                  <ItemRow
                    item={item}
                    selected={selected === `v-item-${item.id}`}
                    columns={columns}
                  />
                </box>
              );
            })
          )}
        </box>
      );
    }
    case "detail":
      return (
        <box flexDirection="column" flexShrink={0} gap={1}>
          {tree.fields && tree.fields.length > 0 ? (
            <box flexDirection="column">
              {tree.fields.map((field) => (
                <box key={field.label} flexDirection="row">
                  <box width={18} flexShrink={0}>
                    <text fg={colors.muted}>{field.label}</text>
                  </box>
                  <text fg={toneColor(field.tone)} wrapMode="word">
                    {field.value}
                  </text>
                </box>
              ))}
            </box>
          ) : null}
          {tree.markdown ? (
            <text fg={colors.text} wrapMode="word">
              {tree.markdown}
            </text>
          ) : null}
        </box>
      );
    case "message":
      return (
        <box flexDirection="column" flexShrink={0} gap={1}>
          <text fg={toneColor(tree.tone ?? "default")}>{tree.title}</text>
          {tree.body ? (
            <text fg={colors.text} wrapMode="word">
              {tree.body}
            </text>
          ) : null}
        </box>
      );
    case "form":
      return (
        <box flexDirection="column" flexShrink={0} gap={1}>
          {visibleFields(tree, state.values).map((field) => {
            const key = `v-field-${field.id}`;
            const active = selected === key;
            const editing = state.editingField === field.id;
            const value =
              field.kind === "tags" && editing ? state.tagDrafts[field.id] : state.values[field.id];
            return (
              <box key={field.id} id={key} flexDirection="column" flexShrink={0}>
                <text fg={active ? colors.accent : colors.muted}>
                  {field.label}
                  {field.required ? " *" : ""}
                </text>
                <box
                  border
                  borderStyle="rounded"
                  borderColor={active ? colors.accent : colors.border}
                  paddingLeft={1}
                  paddingRight={1}
                >
                  <text fg={colors.text} wrapMode={field.kind === "multiline" ? "word" : "none"}>
                    {fieldDisplay(field, value, editing) ||
                      ("placeholder" in field && field.placeholder ? field.placeholder : " ")}
                  </text>
                </box>
                {field.help ? (
                  <text fg={colors.muted} wrapMode="word">
                    {field.help}
                  </text>
                ) : null}
              </box>
            );
          })}
          {tree.error ? <text fg={colors.error}>{tree.error}</text> : null}
          <box id="v-submit">
            <ActionButton action={tree.submit} selected={selected === "v-submit"} />
          </box>
        </box>
      );
    case "log":
      return (
        <box flexDirection="column" flexShrink={0}>
          {tree.lines.length === 0 ? <text fg={colors.muted}>No output yet.</text> : null}
          {tree.lines.map((line, index) => (
            <text key={`l${String(index)}`} fg={colors.text} wrapMode="char">
              {line || " "}
            </text>
          ))}
        </box>
      );
    case "diff":
      return (
        <box flexDirection="column" flexShrink={0}>
          {tree.files.length === 0 ? (
            <text fg={colors.muted}>{tree.empty ?? "No changes."}</text>
          ) : null}
          {tree.files.map((file) => (
            <box key={file.path} flexDirection="column" flexShrink={0} paddingBottom={1}>
              <text fg={colors.accent}>{file.path}</text>
              {diffLines(file.patch).map((line, index) => (
                <text
                  key={`${file.path}:${String(index)}`}
                  fg={
                    line.kind === "add"
                      ? colors.success
                      : line.kind === "del"
                        ? colors.error
                        : line.kind === "hunk"
                          ? colors.accent
                          : colors.muted
                  }
                  wrapMode="char"
                >
                  {line.text || " "}
                </text>
              ))}
            </box>
          ))}
        </box>
      );
    case "transcript":
      return (
        <box flexDirection="column" flexShrink={0} gap={1}>
          {tree.entries.length === 0 ? <text fg={colors.muted}>No messages yet.</text> : null}
          {tree.entries.map((entry) => (
            <TranscriptRow key={entry.id} entry={entry} selectedKey={selected} />
          ))}
          {tree.prompt ? (
            <box id="v-prompt" flexDirection="column" flexShrink={0}>
              <box
                border
                borderStyle="rounded"
                borderColor={selected === "v-prompt" ? colors.accent : colors.border}
                paddingLeft={1}
                paddingRight={1}
              >
                <text fg={state.prompt ? colors.text : colors.muted} wrapMode="word">
                  {state.prompt
                    ? `${state.prompt}${selected === "v-prompt" ? "▏" : ""}`
                    : tree.prompt.placeholder}
                </text>
              </box>
            </box>
          ) : null}
        </box>
      );
    case "stack":
      return (
        <box flexDirection="column" flexShrink={0} gap={1}>
          {tree.children.map((child, index) => (
            <box key={`s${String(index)}`} flexDirection="column" flexShrink={0}>
              {child.type !== "terminal" && "title" in child && child.title ? (
                <text fg={colors.accent}>{child.title}</text>
              ) : null}
              <ViewBody
                tree={child}
                state={{
                  ...state,
                  selectedKey: state.selectedKey?.replace(`v${String(index)}-`, "v-") ?? null,
                }}
              />
            </box>
          ))}
        </box>
      );
    case "terminal":
      return <text fg={colors.muted}>Opening the terminal…</text>;
  }
}

function TranscriptRow({
  entry,
  selectedKey,
}: {
  entry: TranscriptEntry;
  selectedKey: string | null;
}) {
  switch (entry.kind) {
    case "user":
      return (
        <box flexDirection="column" flexShrink={0}>
          <text fg={colors.accent}>you</text>
          <text fg={colors.text} wrapMode="word">
            {entry.text}
          </text>
        </box>
      );
    case "agent":
      return (
        <text fg={colors.text} wrapMode="word">
          {entry.text}
        </text>
      );
    case "reasoning":
      return (
        <text fg={colors.muted} wrapMode="word">
          {`thinking: ${entry.text.length > 400 ? `${entry.text.slice(0, 400)}…` : entry.text}`}
        </text>
      );
    case "tool":
      return (
        <box flexDirection="column" flexShrink={0}>
          <text wrapMode="word">
            <span fg={toolStatusColor(entry.status)}>● </span>
            <span fg={colors.text}>{entry.title}</span>
            <span fg={colors.muted}> · {entry.status}</span>
          </text>
          {entry.detail ? (
            <text fg={colors.muted} wrapMode="char">
              {entry.detail}
            </text>
          ) : null}
          {(entry.diff ?? []).map((file) => (
            <box key={file.path} flexDirection="column" paddingLeft={2}>
              <text fg={colors.accent}>{file.path}</text>
              {diffLines(file.patch)
                .slice(0, 40)
                .map((line, index) => (
                  <text
                    key={`${file.path}:${String(index)}`}
                    fg={
                      line.kind === "add"
                        ? colors.success
                        : line.kind === "del"
                          ? colors.error
                          : colors.muted
                    }
                    wrapMode="char"
                  >
                    {line.text || " "}
                  </text>
                ))}
            </box>
          ))}
        </box>
      );
    case "plan":
      return (
        <box flexDirection="column" flexShrink={0}>
          <text fg={colors.muted}>plan</text>
          {entry.entries.map((item, index) => (
            <text
              key={`${entry.id}-${String(index)}`}
              fg={item.status === "completed" ? colors.success : colors.text}
            >
              {item.status === "completed" ? "✓ " : item.status === "in_progress" ? "› " : "· "}
              {item.content}
            </text>
          ))}
        </box>
      );
    case "approval":
    case "question":
      return (
        <box
          flexDirection="column"
          flexShrink={0}
          border
          borderStyle="rounded"
          borderColor={entry.answer === undefined ? colors.warning : colors.border}
          paddingLeft={1}
          paddingRight={1}
        >
          <text fg={colors.warning} wrapMode="word">
            {entry.kind === "approval" ? entry.title : entry.text}
          </text>
          {entry.answer !== undefined ? (
            <text fg={colors.muted}>Answered: {entry.answer}</text>
          ) : (
            entry.options.map((option, index) => (
              <box
                key={`${entry.id}-${option.id}-${String(index)}`}
                id={`v-opt-${entry.id}-${String(index)}`}
              >
                <ActionButton
                  action={option}
                  selected={selectedKey === `v-opt-${entry.id}-${String(index)}`}
                />
              </box>
            ))
          )}
        </box>
      );
    case "notice":
      return (
        <text fg={transcriptColor(entry)} wrapMode="word">
          {entry.text}
        </text>
      );
  }
}

function viewActions(tree: View): Action[] {
  if (tree.type === "terminal") return [];
  if (tree.type === "stack") return tree.children.flatMap(viewActions);
  return tree.actions ?? [];
}

function scrollsToEnd(tree: View | null): boolean {
  if (!tree) return false;
  if (tree.type === "transcript") return true;
  if (tree.type === "log") return tree.follow !== false;
  return false;
}

/**
 * State plus a ref that updates synchronously, so a key handled before the
 * next render still sees what the previous key did.
 */
function useSyncState<T>(
  initial: T,
): [T, (next: T | ((previous: T) => T)) => void, { current: T }] {
  const [value, setValue] = useState(initial);
  const ref = useRef(value);
  const set = useCallback((next: T | ((previous: T) => T)) => {
    const resolved = typeof next === "function" ? (next as (previous: T) => T)(ref.current) : next;
    ref.current = resolved;
    setValue(resolved);
  }, []);
  return [value, set, ref];
}

export function PluginViewScreen(props: PluginViewScreenProps) {
  const { host, pluginId, viewId, params } = props;
  const paramsKey = JSON.stringify(params);
  const [snapshot, setSnapshot] = useState<ViewSnapshot>({ title: "", tree: null, loading: true });
  const [selectedKey, setSelectedKey, selectedKeyRef] = useSyncState<string | null>(null);
  const [values, setValues, valuesRef] = useSyncState<FormValues>({});
  const [editingField, setEditingField, editingRef] = useSyncState<string | null>(null);
  const [tagDrafts, setTagDrafts, tagDraftsRef] = useSyncState<Record<string, string>>({});
  const [prompt, setPrompt, promptRef] = useSyncState("");
  const [confirming, setConfirming, confirmingRef] = useSyncState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const sessionRef = useRef<ViewSession | null>(null);
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);
  const formIdentity = useRef<string>("");
  const propsRef = useRef(props);
  propsRef.current = props;

  // biome-ignore lint/correctness/useExhaustiveDependencies: paramsKey stands for params.
  useEffect(() => {
    const session = new ViewSession(host, { pluginId, viewId }, params);
    sessionRef.current = session;
    const unsubscribe = session.subscribe(setSnapshot);
    return () => {
      unsubscribe();
      session.close();
      sessionRef.current = null;
    };
  }, [host, pluginId, viewId, paramsKey]);

  const tree = snapshot.tree;
  const stops = useMemo(() => (tree ? selectables(tree, "v", values) : []), [tree, values]);
  const selectedIndex = Math.max(
    0,
    stops.findIndex((stop) => stop.key === selectedKey),
  );
  const selected: Selectable | undefined = stops[selectedIndex];
  const stopsRef = useRef(stops);
  stopsRef.current = stops;
  const treeRef = useRef(tree);
  treeRef.current = tree;

  /** The latest interaction state, for handlers that run between renders. */
  function latest() {
    const list = stopsRef.current;
    const current = list.find((stop) => stop.key === selectedKeyRef.current) ?? list[0];
    const editing = editingRef.current;
    return {
      tree: treeRef.current,
      selected: current,
      editingField: editing,
      values: valuesRef.current,
      tagDrafts: tagDraftsRef.current,
      prompt: promptRef.current,
      confirming: confirmingRef.current,
      editingText:
        (current?.kind === "field" && editing === current.field.id) || current?.kind === "prompt",
    };
  }

  // Reset form values when a new form (by field ids) arrives.
  useEffect(() => {
    const form = formOf(tree);
    const identity = form
      ? form.fields.map((field) => `${field.id}=${JSON.stringify(field.value ?? null)}`).join("|")
      : "";
    if (identity !== formIdentity.current) {
      formIdentity.current = identity;
      setValues(form ? initialFormValues(form) : {});
      setEditingField(null);
    }
  }, [tree, setEditingField, setValues]);

  // Keep the cursor on a real stop.
  useEffect(() => {
    if (stops.length === 0) {
      if (selectedKey !== null) setSelectedKey(null);
      return;
    }
    if (!stops.some((stop) => stop.key === selectedKey)) {
      const promptStop = stops.find((stop) => stop.kind === "prompt");
      setSelectedKey(promptStop?.key ?? stops[0]?.key ?? null);
    }
  }, [stops, selectedKey, setSelectedKey]);

  useEffect(() => {
    if (scrollsToEnd(tree)) {
      scrollRef.current?.scrollTo(Number.POSITIVE_INFINITY);
    } else if (selected) {
      const id = selected.kind === "item" ? `row-${selected.item.id}` : selected.key;
      scrollRef.current?.scrollChildIntoView(id, { align: "nearest" });
    }
  }, [tree, selected]);

  // A terminal view hands over to the frontend's own terminal.
  useEffect(() => {
    if (tree?.type === "terminal") {
      propsRef.current.onTerminal({
        sandboxId: tree.sandboxId,
        sessionId: tree.sessionId,
        ...(tree.title ? { label: tree.title } : {}),
      });
    }
  }, [tree]);

  const editingText =
    (selected?.kind === "field" && editingField === selected.field.id) ||
    selected?.kind === "prompt";

  useEffect(() => {
    const hints: ActionHint[] = [];
    if (confirming) {
      hints.push(["enter", "confirm"], ["esc", "cancel"]);
    } else if (editingText) {
      hints.push(["enter", selected?.kind === "prompt" ? "send" : "done"], ["esc", "stop typing"]);
      if (selected?.kind === "prompt") hints.push(["↑", "move up"]);
    } else {
      if (stops.length > 0) hints.push(["↑/↓", "move"], ["enter", "select"]);
      const seen = new Set<string>();
      const add = (action: Action) => {
        if (action.shortcut && !seen.has(action.shortcut)) {
          seen.add(action.shortcut);
          hints.push([action.shortcut, action.title.toLowerCase()]);
        }
      };
      if (selected?.kind === "item") selected.item.actions?.forEach(add);
      if (tree) viewActions(tree).forEach(add);
      if (props.homeTabKey) hints.push(["tab", "switch tab"]);
      else hints.push(["esc", "back"]);
    }
    propsRef.current.onHints(hints);
  }, [confirming, editingText, selected, stops, tree, props.homeTabKey]);

  function report(outcome: ActionOutcome): void {
    const p = propsRef.current;
    if (outcome.error) p.onToast("error", outcome.error);
    if (outcome.toast) p.onToast(toastKind(outcome.toast.tone), outcome.toast.message);
    if (outcome.terminal) p.onTerminal(outcome.terminal);
    if (outcome.switchProfile) p.onSwitchProfile(outcome.switchProfile);
    else if (outcome.openSandbox) p.onOpenSandbox(outcome.openSandbox);
    else if (outcome.home) p.onHome();
    else if (outcome.navigate) p.onNavigate(outcome.navigate);
    else if (outcome.back) p.onBack();
  }

  async function perform(
    action: Action,
    extra: { values?: FormValues; text?: string } = {},
  ): Promise<void> {
    const session = sessionRef.current;
    if (!session || busy) return;
    if (action.disabled) {
      propsRef.current.onToast(
        "info",
        action.description ?? `${action.title} isn't available right now.`,
      );
      return;
    }
    setBusy(true);
    try {
      const outcome = await session.action(action.id, action.args as JsonObject | undefined, extra);
      report(outcome);
    } finally {
      setBusy(false);
    }
  }

  function trigger(action: Action, extra: { values?: FormValues; text?: string } = {}): void {
    if (action.confirm || action.style === "destructive") {
      setConfirming(action);
      return;
    }
    void perform(action, extra);
  }

  function submitForm(action: Action): void {
    const { tree, values, tagDrafts, editingField } = latest();
    const form = formOf(tree);
    if (!form) return;
    const finalValues = { ...values };
    for (const [id, draft] of Object.entries(tagDrafts)) {
      if (editingField === id) finalValues[id] = parseTags(draft);
    }
    const missing = missingRequired(form, finalValues);
    if (missing.length > 0) {
      propsRef.current.onToast("error", `Fill in ${missing.join(", ")}.`);
      return;
    }
    setEditingField(null);
    trigger(action, { values: finalValues });
  }

  function activate(stop: Selectable): void {
    const { prompt, editingField, values } = latest();
    switch (stop.kind) {
      case "item": {
        const first = stop.item.actions?.[0];
        if (first) trigger(first);
        return;
      }
      case "action":
      case "option":
        trigger(stop.action);
        return;
      case "submit":
        submitForm(stop.action);
        return;
      case "prompt":
        if (prompt.trim() === "") return;
        trigger(stop.action, { text: prompt });
        setPrompt("");
        return;
      case "field": {
        const field = stop.field;
        if (field.kind === "boolean") {
          setValues((current) => ({ ...current, [field.id]: !(current[field.id] === true) }));
        } else if (field.kind === "select") {
          setValues((current) => ({
            ...current,
            [field.id]: cycleSelect(field, String(current[field.id] ?? ""), 1),
          }));
        } else if (isTextField(field)) {
          if (editingField === field.id) {
            finishEditing(field);
          } else {
            if (field.kind === "tags") {
              const current = values[field.id];
              setTagDrafts((drafts) => ({
                ...drafts,
                [field.id]: Array.isArray(current) ? current.join(", ") : "",
              }));
            }
            setEditingField(field.id);
          }
        }
        return;
      }
    }
  }

  function finishEditing(field: FormField): void {
    const { tagDrafts } = latest();
    if (field.kind === "tags") {
      setValues((current) => ({ ...current, [field.id]: parseTags(tagDrafts[field.id] ?? "") }));
    }
    setEditingField(null);
  }

  // Keys can arrive faster than renders; move from the latest selection, not this render's.
  function move(delta: number): void {
    setSelectedKey((current) => {
      const list = stopsRef.current;
      if (list.length === 0) return current;
      const index = Math.max(
        0,
        list.findIndex((stop) => stop.key === current),
      );
      const next = Math.min(list.length - 1, Math.max(0, index + delta));
      return list[next]?.key ?? current;
    });
  }

  function typeInto(text: string): boolean {
    const { selected, editingField } = latest();
    if (selected?.kind === "prompt") {
      setPrompt((current) => current + text);
      return true;
    }
    if (selected?.kind === "field" && editingField === selected.field.id) {
      const field = selected.field;
      if (field.kind === "tags") {
        setTagDrafts((drafts) => ({ ...drafts, [field.id]: (drafts[field.id] ?? "") + text }));
      } else {
        setValues((current) => ({
          ...current,
          [field.id]: String(current[field.id] ?? "") + text,
        }));
      }
      return true;
    }
    return false;
  }

  function backspace(): void {
    const { selected, editingField } = latest();
    if (selected?.kind === "prompt") {
      setPrompt((current) => dropLast(current));
    } else if (selected?.kind === "field" && editingField === selected.field.id) {
      const field = selected.field;
      if (field.kind === "tags") {
        setTagDrafts((drafts) => ({ ...drafts, [field.id]: dropLast(drafts[field.id] ?? "") }));
      } else {
        setValues((current) => ({
          ...current,
          [field.id]: dropLast(String(current[field.id] ?? "")),
        }));
      }
    }
  }

  usePaste((event) => {
    const { selected } = latest();
    const text = decodePasteBytes(event.bytes).replace(/\r\n?/g, "\n");
    typeInto(
      selected?.kind === "field" && selected.field.kind !== "multiline"
        ? text.replace(/\n/g, " ")
        : text,
    );
  });

  useKeyboard((key) => {
    const p = propsRef.current;
    const { tree, selected, values, confirming, editingText } = latest();
    if (key.ctrl && key.name === "c") {
      p.onQuit();
      return;
    }
    const pressed = actionKey(key);

    if (confirming) {
      key.preventDefault();
      if (pressed === "enter" || pressed === "y") {
        const action = confirming;
        setConfirming(null);
        const form = formOf(tree);
        void perform(action, form && action.id === form.submit.id ? { values } : {});
      } else if (pressed === "esc" || pressed === "n") {
        setConfirming(null);
      }
      return;
    }

    if (editingText) {
      if (pressed === "esc") {
        key.preventDefault();
        if (selected?.kind === "field") finishEditing(selected.field);
        else move(-1);
        return;
      }
      if (pressed === "enter") {
        key.preventDefault();
        if (selected?.kind === "field" && selected.field.kind === "multiline" && key.shift) {
          typeInto("\n");
          return;
        }
        if (selected) activate(selected);
        return;
      }
      if (key.name === "backspace") {
        key.preventDefault();
        backspace();
        return;
      }
      if (key.name === "up" && selected?.kind === "prompt") {
        key.preventDefault();
        move(-1);
        return;
      }
      if (key.name === "tab" && selected?.kind === "field") {
        key.preventDefault();
        finishEditing(selected.field);
        move(key.shift ? -1 : 1);
        return;
      }
      const char = printable(key);
      if (char !== null) {
        key.preventDefault();
        typeInto(char);
      }
      return;
    }

    if (p.homeTabKey && p.onHomeTab) {
      if (key.name === "tab") {
        key.preventDefault();
        p.onHomeTab({ delta: key.shift ? -1 : 1 });
        return;
      }
      if (pressed && /^[1-9]$/.test(pressed)) {
        key.preventDefault();
        p.onHomeTab({ index: Number(pressed) - 1 });
        return;
      }
    }

    if (key.name === "up" || pressed === "k") {
      key.preventDefault();
      move(-1);
      return;
    }
    if (key.name === "down" || pressed === "j" || (key.name === "tab" && !key.shift)) {
      key.preventDefault();
      move(1);
      return;
    }
    if (key.name === "tab" && key.shift) {
      key.preventDefault();
      move(-1);
      return;
    }
    if (key.name === "pageup") {
      scrollRef.current?.scrollBy(-10);
      return;
    }
    if (key.name === "pagedown") {
      scrollRef.current?.scrollBy(10);
      return;
    }
    if (
      selected?.kind === "field" &&
      selected.field.kind === "select" &&
      (key.name === "left" || key.name === "right")
    ) {
      key.preventDefault();
      const field = selected.field;
      setValues((current) => ({
        ...current,
        [field.id]: cycleSelect(
          field,
          String(current[field.id] ?? ""),
          key.name === "left" ? -1 : 1,
        ),
      }));
      return;
    }
    if (pressed === "enter") {
      key.preventDefault();
      if (selected) activate(selected);
      return;
    }
    if (pressed === "esc") {
      key.preventDefault();
      if (!p.homeTabKey) p.onBack();
      return;
    }
    if (pressed && tree) {
      const action = shortcutAction(tree, selected, pressed);
      if (action) {
        key.preventDefault();
        trigger(action);
        return;
      }
      if (pressed === "r" && tree.type === "message" && !tree.actions?.length) {
        void sessionRef.current?.render();
      }
    }
  });

  const actions = tree ? (tree.type === "stack" ? [] : viewActions(tree)) : [];
  const actionStops = stops.filter((stop) => stop.kind === "action");
  // A transcript names its conversation; other views go by their page's title.
  const title =
    tree?.type === "transcript" && tree.title
      ? tree.title
      : snapshot.title || (tree && "title" in tree ? (tree.title ?? "") : "");
  const status = tree?.type === "transcript" ? tree.status : undefined;

  return (
    <box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={0}>
      {props.homeTabKey ? <HomeTabs active={props.homeTabKey} /> : null}
      <box
        flexDirection="column"
        flexGrow={1}
        flexShrink={1}
        minHeight={0}
        border
        borderStyle="rounded"
        borderColor={colors.border}
        backgroundColor={colors.panel}
        title={title}
        titleColor={colors.accent}
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
      >
        {status ? (
          <box flexDirection="row" flexShrink={0} paddingBottom={1}>
            <BadgeView badge={status} />
          </box>
        ) : null}
        <scrollbox ref={scrollRef} flexGrow={1} flexShrink={1} width="100%" scrollY>
          {snapshot.loading || !tree ? (
            <text fg={colors.muted}>Loading…</text>
          ) : (
            <ViewBody
              tree={tree}
              state={{ selectedKey, values, editingField, tagDrafts, prompt }}
            />
          )}
          {actions.length > 0 && tree?.type !== "form" ? (
            <box flexDirection="column" flexShrink={0} paddingTop={1}>
              {actionStops
                .filter((stop) => stop.key.startsWith("v-action-"))
                .map((stop) =>
                  stop.kind === "action" ? (
                    <box key={stop.key} id={stop.key}>
                      <ActionButton action={stop.action} selected={stop.key === selectedKey} />
                    </box>
                  ) : null,
                )}
            </box>
          ) : null}
        </scrollbox>
        {confirming ? (
          <box
            flexDirection="column"
            flexShrink={0}
            border
            borderStyle="rounded"
            borderColor={confirming.style === "destructive" ? colors.error : colors.warning}
            paddingLeft={1}
            paddingRight={1}
          >
            <text fg={confirming.style === "destructive" ? colors.error : colors.warning}>
              {confirming.confirm?.title ?? `${confirming.title}?`}
            </text>
            {confirming.confirm?.body ? (
              <text fg={colors.text} wrapMode="word">
                {confirming.confirm.body}
              </text>
            ) : null}
            <text fg={colors.muted}>
              enter {confirming.confirm?.confirmLabel ?? confirming.title} · esc cancel
            </text>
          </box>
        ) : null}
        {busy ? <text fg={colors.muted}>Working…</text> : null}
      </box>
    </box>
  );
}
