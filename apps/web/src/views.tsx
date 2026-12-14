/**
 * Renders plugin view trees in the browser with lewui. The same JSON the TUI
 * draws; the server only runs actions that are in the tree it last sent.
 */
import type {
  Action,
  Badge as BadgeData,
  DiffView,
  FormField,
  FormValues,
  FormView,
  ListItem,
  ListView,
  ToolCallEntry,
  TranscriptEntry,
  TranscriptView,
  View,
} from "@lewdev/plugin-api";
import { fieldVisible, visibleFields } from "@lewdev/plugin-api";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button, type ButtonVariant } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeBlock } from "@/components/ui/code-block";
import { Composer } from "@/components/ui/composer";
import {
  DescriptionDetails,
  DescriptionList,
  DescriptionTerm,
} from "@/components/ui/description-list";
import { Disclosure } from "@/components/ui/disclosure";
import { EmptyState, Notice } from "@/components/ui/feedback";
import { Description, Field, FieldGroup, Label } from "@/components/ui/fieldset";
import { Heading } from "@/components/ui/heading";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Inline, Panel, Stack } from "@/components/ui/layout";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { type ProgressStep, ProgressSteps } from "@/components/ui/progress-steps";
import { Reasoning } from "@/components/ui/reasoning";
import { ScrollArea, useStickToBottom } from "@/components/ui/scroll-area";
import { SearchField } from "@/components/ui/search-field";
import { Select, SelectLabel, SelectOption } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { StreamingMarkdown } from "@/components/ui/streaming-markdown";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TagInput } from "@/components/ui/tag-input";
import { Text } from "@/components/ui/text";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip } from "@/components/ui/tooltip";
import type { Tone } from "./types";

export type RunAction = (
  action: Action,
  extra?: { values?: FormValues; text?: string },
) => Promise<void>;

// ---------------------------------------------------------------- tones

/** The plugin schema's semantic tones, mapped onto lewui's. */
export function badgeTone(tone: Tone | undefined): BadgeTone {
  switch (tone) {
    case "ok":
      return "success";
    case "warn":
      return "warning";
    case "error":
      return "danger";
    case "accent":
      return "primary";
    case "running":
      return "info";
    default:
      return "neutral";
  }
}

type TextTone = "foreground" | "muted" | "danger" | "success" | "warning";

export function textTone(tone: Tone | undefined): TextTone {
  switch (tone) {
    case "ok":
      return "success";
    case "warn":
      return "warning";
    case "error":
      return "danger";
    case "muted":
      return "muted";
    default:
      return "foreground";
  }
}

function noticeVariant(tone: Tone | undefined): "error" | "success" | "info" | "warning" {
  if (tone === "error") return "error";
  if (tone === "warn") return "warning";
  if (tone === "ok") return "success";
  return "info";
}

function panelTone(tone: Tone | undefined): "neutral" | "danger" | "warning" | "success" | "info" {
  if (tone === "error") return "danger";
  if (tone === "warn") return "warning";
  if (tone === "ok") return "success";
  if (tone === "accent" || tone === "running") return "info";
  return "neutral";
}

function buttonVariant(action: Action, fallback: ButtonVariant = "outline"): ButtonVariant {
  if (action.style === "primary") return "primary";
  if (action.style === "destructive") return "danger";
  return fallback;
}

function actionKey(action: Action): string {
  return `${action.id}:${JSON.stringify(action.args ?? {})}`;
}

function StatusBadge({ badge }: { badge: BadgeData }) {
  return <Badge tone={badgeTone(badge.tone)}>{badge.text}</Badge>;
}

// ---------------------------------------------------------------- actions

export function ActionButton({
  action,
  run,
  variant,
}: {
  action: Action;
  run: RunAction;
  variant?: ButtonVariant;
}) {
  const [pending, setPending] = useState(false);
  const button = (
    <Button
      variant={variant ?? buttonVariant(action)}
      disabled={action.disabled}
      loading={pending}
      onClick={async () => {
        setPending(true);
        try {
          await run(action);
        } finally {
          setPending(false);
        }
      }}
    >
      {action.title}
    </Button>
  );
  const hint = action.description ?? (action.shortcut ? `Shortcut: ${action.shortcut}` : null);
  return hint ? <Tooltip content={hint}>{button}</Tooltip> : button;
}

/** A row of actions, at the end, with destructive ones first and primary ones last. */
function Actions({ actions, run }: { actions: Action[] | undefined; run: RunAction }) {
  if (!actions || actions.length === 0) return null;
  // Up to three show as buttons. Past that, the primary ones and the first
  // two others stay as buttons and the rest go in a ⋯ menu.
  const shown =
    actions.length <= 3
      ? actions
      : [
          ...actions.filter((action) => action.style === "default" || !action.style).slice(0, 2),
          ...actions.filter((action) => action.style === "primary"),
        ];
  const rest = actions.filter((action) => !shown.includes(action));
  const primaryLast = [...shown].sort(
    (a, b) => Number(a.style === "primary") - Number(b.style === "primary"),
  );
  return (
    <Inline justify="end" gap="sm">
      <ActionMenu label="More actions" actions={rest} run={run} />
      {primaryLast.map((action) => (
        <ActionButton key={actionKey(action)} action={action} run={run} />
      ))}
    </Inline>
  );
}

/** A record's other actions, in a ⋯ menu; destructive ones last, after a separator. */
function ActionMenu({ label, actions, run }: { label: string; actions: Action[]; run: RunAction }) {
  if (actions.length === 0) return null;
  const safe = actions.filter((action) => action.style !== "destructive");
  const destructive = actions.filter((action) => action.style === "destructive");
  return (
    <Menu>
      <MenuTrigger variant="ghost" aria-label={label}>
        <Icon name="more" />
      </MenuTrigger>
      <MenuPopup anchor="bottom end">
        {safe.map((action) => (
          <MenuItem
            key={actionKey(action)}
            disabled={action.disabled}
            onClick={() => void run(action)}
          >
            <MenuItemLabel>{action.title}</MenuItemLabel>
          </MenuItem>
        ))}
        {safe.length > 0 && destructive.length > 0 ? <MenuSeparator /> : null}
        {destructive.map((action) => (
          <MenuItem
            key={actionKey(action)}
            variant="danger"
            disabled={action.disabled}
            onClick={() => void run(action)}
          >
            <MenuItemLabel>{action.title}</MenuItemLabel>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

// ---------------------------------------------------------------- list

function ItemRow({ item, columns, run }: { item: ListItem; columns: number; run: RunAction }) {
  const [primary, ...rest] = item.actions ?? [];
  return (
    <TableRow {...(primary ? { onSelect: () => void run(primary), title: primary.title } : {})}>
      <TableCell>
        <Text as="div" tone={textTone(item.tone)} weight="medium">
          {item.title}
        </Text>
        {item.subtitle ? (
          <Text as="div" size="sm">
            {item.subtitle}
          </Text>
        ) : null}
      </TableCell>
      {Array.from({ length: columns }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
        <TableCell key={index} tone="muted">
          {item.cells?.[index] ?? ""}
        </TableCell>
      ))}
      <TableCell align="end">
        <Inline gap="xs" justify="end" wrap={false}>
          {(item.badges ?? []).map((badge) => (
            <StatusBadge key={badge.text} badge={badge} />
          ))}
          <ActionMenu label={`Actions for ${item.title}`} actions={rest} run={run} />
        </Inline>
      </TableCell>
    </TableRow>
  );
}

function ListRenderer({ tree, run }: { tree: ListView; run: RunAction }) {
  const [filter, setFilter] = useState("");
  const extraColumns = Math.max(0, (tree.columns?.length ?? 1) - 1);
  const matches = (item: ListItem) =>
    filter === "" ||
    `${item.title} ${item.subtitle ?? ""} ${(item.cells ?? []).join(" ")}`
      .toLowerCase()
      .includes(filter.toLowerCase());
  const sections = [
    ...(tree.items ? [{ title: "", items: tree.items }] : []),
    ...(tree.sections ?? []),
  ].map((section) => ({ ...section, items: section.items.filter(matches) }));
  const empty = sections.every((section) => section.items.length === 0);
  const columnCount = extraColumns + 2;
  return (
    <Stack gap="lg">
      {tree.note ? <Text>{tree.note}</Text> : null}
      {tree.filterPlaceholder || tree.actions?.length ? (
        <Inline justify="between" gap="md">
          {tree.filterPlaceholder ? (
            <div className="w-full sm:w-80">
              <SearchField
                label={tree.filterPlaceholder.replace(/(…|\.\.\.)$/, "")}
                value={filter}
                onSearch={setFilter}
              />
            </div>
          ) : (
            <span />
          )}
          <Actions actions={tree.actions} run={run} />
        </Inline>
      ) : null}
      {empty ? (
        <EmptyState
          title={filter ? "Nothing matches" : (tree.empty ?? "Nothing here yet")}
          description={
            filter ? `No item matches “${filter}”.` : "Items show here as soon as there are any."
          }
        />
      ) : (
        <Table density="compact">
          <TableHead>
            <TableRow>
              {(tree.columns ?? [{ title: "Name" }]).map((column) => (
                <TableHeader key={column.title}>{column.title}</TableHeader>
              ))}
              <TableHeader align="end">
                <span className="sr-only">Status and actions</span>
              </TableHeader>
            </TableRow>
          </TableHead>
          {sections.map((section) =>
            section.items.length === 0 ? null : (
              <TableBody key={section.title || "items"}>
                {section.title ? (
                  <TableRow>
                    <TableCell colSpan={columnCount}>
                      <Heading level={3} size="sm">
                        {section.title}
                      </Heading>
                    </TableCell>
                  </TableRow>
                ) : null}
                {section.items.map((item) => (
                  <ItemRow key={item.id} item={item} columns={extraColumns} run={run} />
                ))}
              </TableBody>
            ),
          )}
        </Table>
      )}
    </Stack>
  );
}

// ---------------------------------------------------------------- form

function initialValues(form: FormView): FormValues {
  const values: FormValues = {};
  for (const field of form.fields) {
    if (field.kind === "boolean") values[field.id] = field.value ?? false;
    else if (field.kind === "tags") values[field.id] = field.value ?? [];
    else values[field.id] = field.value ?? "";
  }
  return values;
}

function FieldControl({
  field,
  value,
  invalid,
  onChange,
}: {
  field: FormField;
  value: FormValues[string] | undefined;
  invalid: boolean;
  onChange: (value: FormValues[string]) => void;
}) {
  switch (field.kind) {
    case "boolean":
      return (
        <Checkbox
          checked={value === true}
          onCheckedChange={(checked) => onChange(checked)}
          {...(field.help ? { description: field.help } : {})}
        >
          {field.label}
        </Checkbox>
      );
    case "select":
      return (
        <Field>
          <Label>{field.label}</Label>
          <Select value={String(value ?? "")} invalid={invalid} onChange={(next) => onChange(next)}>
            {field.options.map((option) => (
              <SelectOption key={option.value} value={option.value}>
                <SelectLabel>{option.label}</SelectLabel>
              </SelectOption>
            ))}
          </Select>
          {field.help ? <Description>{field.help}</Description> : null}
        </Field>
      );
    case "tags":
      return (
        <Field>
          <Label>{field.label}</Label>
          <TagInput
            value={Array.isArray(value) ? value : []}
            invalid={invalid}
            onValueChange={(tags) => onChange(tags)}
          />
          {field.help ? <Description>{field.help}</Description> : null}
        </Field>
      );
    case "multiline":
      return (
        <Field>
          <Label>{field.label}</Label>
          <Textarea
            rows={6}
            invalid={invalid}
            value={String(value ?? "")}
            placeholder={field.placeholder}
            onChange={(event) => onChange(event.target.value)}
          />
          {field.help ? <Description>{field.help}</Description> : null}
        </Field>
      );
    default:
      return (
        <Field>
          <Label>{field.label}</Label>
          <Input
            type={field.kind === "secret" ? "password" : field.kind === "url" ? "url" : "text"}
            autoComplete={field.kind === "secret" ? "new-password" : "off"}
            invalid={invalid}
            required={field.required}
            value={String(value ?? "")}
            placeholder={field.placeholder}
            onChange={(event) => onChange(event.target.value)}
          />
          {field.help ? <Description>{field.help}</Description> : null}
        </Field>
      );
  }
}

function FormRenderer({ tree, run }: { tree: FormView; run: RunAction }) {
  const identity = tree.fields
    .map((field) => `${field.id}=${JSON.stringify(field.value ?? null)}`)
    .join("|");
  const [values, setValues] = useState<FormValues>(() => initialValues(tree));
  const [missing, setMissing] = useState<{ id: string; label: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the form's fields change
  useEffect(() => {
    setValues(initialValues(tree));
  }, [identity]);
  const submit = async () => {
    const absent = tree.fields.find((field) => {
      if (!field.required || !fieldVisible(field, values)) return false;
      const value = values[field.id];
      return value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
    });
    if (absent) {
      setMissing({ id: absent.id, label: absent.label });
      return;
    }
    setMissing(null);
    setSaving(true);
    try {
      await run(tree.submit, { values });
    } finally {
      setSaving(false);
    }
  };
  const error = missing ? `Fill in ${missing.label}.` : tree.error;
  const others = [...(tree.actions ?? [])].sort(
    (a, b) => Number(b.style === "destructive") - Number(a.style === "destructive"),
  );
  return (
    <Stack
      as="form"
      gap="xl"
      onSubmit={(event: { preventDefault(): void }) => {
        event.preventDefault();
        void submit();
      }}
    >
      <FieldGroup>
        {visibleFields(tree, values).map((field) => (
          <FieldControl
            key={field.id}
            field={field}
            value={values[field.id]}
            invalid={missing?.id === field.id}
            onChange={(value) => setValues((current) => ({ ...current, [field.id]: value }))}
          />
        ))}
      </FieldGroup>
      {error ? <Notice variant="error">{error}</Notice> : null}
      <Inline justify="end" gap="sm">
        {others.map((action) => (
          <ActionButton key={actionKey(action)} action={action} run={run} variant="ghost" />
        ))}
        <Button
          type="submit"
          variant={buttonVariant(tree.submit, "primary")}
          loading={saving}
          disabled={tree.submit.disabled}
        >
          {tree.submit.title}
        </Button>
      </Inline>
    </Stack>
  );
}

// ---------------------------------------------------------------- diff and log

function Patch({ path, patch }: { path: string; patch: string }) {
  return (
    <CodeBlock code={patch} highlight="diff" language="diff" label={`Copy the diff of ${path}`} />
  );
}

function DiffRenderer({ tree, run }: { tree: DiffView; run: RunAction }) {
  return (
    <Stack gap="lg">
      <Actions actions={tree.actions} run={run} />
      {tree.files.length === 0 ? (
        <EmptyState
          title={tree.empty ?? "No changes"}
          description="Changed files show here with their diffs."
        />
      ) : null}
      <Stack gap="sm">
        {tree.files.map((file) => (
          <Disclosure
            key={file.path}
            title={file.path}
            bordered
            defaultOpen={tree.files.length <= 8}
          >
            <Patch path={file.path} patch={file.patch} />
          </Disclosure>
        ))}
      </Stack>
    </Stack>
  );
}

function LogRenderer({ lines, follow }: { lines: string[]; follow?: boolean }) {
  const viewport = useRef<HTMLDivElement>(null);
  const { scrollToBottom } = useStickToBottom(viewport);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow new lines
  useEffect(() => {
    if (follow !== false) scrollToBottom("instant");
  }, [lines.length, follow]);
  const text = lines.join("\n");
  return (
    <ScrollArea label="Log" maxHeight="70vh" viewportRef={viewport}>
      <CodeBlock code={text || " "} label="Copy log" language="" />
    </ScrollArea>
  );
}

// ---------------------------------------------------------------- transcript

function toolBadge(status: ToolCallEntry["status"]) {
  switch (status) {
    case "completed":
      return <Badge tone="success">Done</Badge>;
    case "failed":
      return <Badge tone="danger">Failed</Badge>;
    case "in_progress":
      return <Badge tone="info">Running</Badge>;
    case "pending":
      return <Badge>Pending</Badge>;
    default:
      return null;
  }
}

function planState(status: string): ProgressStep["state"] {
  if (status === "completed") return "done";
  if (status === "in_progress") return "active";
  if (status === "failed") return "failed";
  if (status === "cancelled" || status === "skipped") return "skipped";
  return "pending";
}

function TranscriptRow({ entry, run }: { entry: TranscriptEntry; run: RunAction }) {
  switch (entry.kind) {
    case "user":
      return (
        <Stack align="end">
          <Panel variant="filled" padding="sm" className="max-w-[80%]">
            <Text tone="foreground" className="whitespace-pre-wrap">
              {entry.text}
            </Text>
          </Panel>
        </Stack>
      );
    case "agent":
      return <StreamingMarkdown text={entry.text} />;
    case "reasoning":
      return <Reasoning text={entry.text} preview={false} />;
    case "tool":
      return (
        <Disclosure title={entry.title} summary={toolBadge(entry.status)} bordered>
          <Stack gap="sm">
            {entry.detail ? <CodeBlock code={entry.detail} label="Copy output" wrap /> : null}
            {(entry.diff ?? []).map((file) => (
              <Patch key={file.path} path={file.path} patch={file.patch} />
            ))}
          </Stack>
        </Disclosure>
      );
    case "plan":
      return (
        <ProgressSteps
          title="Plan"
          steps={entry.entries.map((item) => ({
            id: item.content,
            title: item.content,
            state: planState(item.status),
          }))}
        />
      );
    case "approval":
    case "question":
      return (
        <Panel tone={entry.answer ? "neutral" : "info"}>
          <Stack gap="sm">
            <Text tone="foreground">{entry.kind === "approval" ? entry.title : entry.text}</Text>
            {entry.answer ? (
              <Text size="sm">Answered: {entry.answer}</Text>
            ) : (
              <Inline justify="end" gap="sm">
                {entry.options.map((option) => (
                  <ActionButton key={actionKey(option)} action={option} run={run} />
                ))}
              </Inline>
            )}
          </Stack>
        </Panel>
      );
    case "notice":
      // A plain status line in the conversation; warnings and failures stand out.
      return entry.tone === "warn" || entry.tone === "error" || entry.tone === "ok" ? (
        <Notice variant={noticeVariant(entry.tone)}>{entry.text}</Notice>
      ) : (
        <Text size="sm" align="center">
          {entry.text}
        </Text>
      );
  }
}

function TranscriptRenderer({ tree, run }: { tree: TranscriptView; run: RunAction }) {
  const end = useRef<HTMLDivElement>(null);
  const count = tree.entries.length;
  const [sending, setSending] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when entries arrive
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [count]);
  const prompt = tree.prompt;
  return (
    <Stack gap="lg">
      {tree.title || tree.status || tree.actions?.length ? (
        <Inline justify="between" gap="md">
          <Inline gap="sm">
            {tree.title ? (
              <Heading level={2} size="base">
                {tree.title}
              </Heading>
            ) : null}
            {tree.status ? <StatusBadge badge={tree.status} /> : null}
          </Inline>
          <Actions actions={tree.actions} run={run} />
        </Inline>
      ) : null}
      <Stack gap="md">
        {tree.entries.length === 0 ? (
          <EmptyState title="No messages yet" description="Send a prompt to start." />
        ) : (
          tree.entries.map((entry) => <TranscriptRow key={entry.id} entry={entry} run={run} />)
        )}
        <div ref={end} />
      </Stack>
      {prompt ? (
        <Composer
          attach={false}
          placeholder={prompt.placeholder}
          label={prompt.action.title}
          status={sending ? "submitted" : "ready"}
          onSubmit={async ({ text }) => {
            setSending(true);
            try {
              await run(prompt.action, { text });
            } finally {
              setSending(false);
            }
          }}
        />
      ) : null}
    </Stack>
  );
}

// ---------------------------------------------------------------- tree

export function ViewTree({
  tree,
  run,
  onTerminal,
}: {
  tree: View;
  run: RunAction;
  onTerminal: (sandboxId: string, sessionId: string) => void;
}) {
  const terminalTarget = tree.type === "terminal" ? `${tree.sandboxId}/${tree.sessionId}` : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: open each terminal target once
  useEffect(() => {
    if (tree.type === "terminal") onTerminal(tree.sandboxId, tree.sessionId);
  }, [terminalTarget]);
  switch (tree.type) {
    case "list":
      return <ListRenderer tree={tree} run={run} />;
    case "detail":
      return (
        <Stack gap="lg">
          {tree.fields?.length ? (
            <DescriptionList>
              {tree.fields.map((field) => (
                <FieldPair key={field.label} label={field.label}>
                  <Text as="span" tone={textTone(field.tone)}>
                    {field.value}
                  </Text>
                </FieldPair>
              ))}
            </DescriptionList>
          ) : null}
          {tree.markdown ? <StreamingMarkdown text={tree.markdown} /> : null}
          <Actions actions={tree.actions} run={run} />
        </Stack>
      );
    case "form":
      return <FormRenderer tree={tree} run={run} />;
    case "log":
      return (
        <Stack gap="md">
          <Actions actions={tree.actions} run={run} />
          <LogRenderer
            lines={tree.lines}
            {...(tree.follow === undefined ? {} : { follow: tree.follow })}
          />
        </Stack>
      );
    case "terminal":
      return (
        <Inline gap="sm">
          <Spinner />
          <Text>Opening the terminal…</Text>
        </Inline>
      );
    case "transcript":
      return <TranscriptRenderer tree={tree} run={run} />;
    case "diff":
      return <DiffRenderer tree={tree} run={run} />;
    case "message":
      return (
        <Panel tone={panelTone(tree.tone)} padding="lg">
          <Stack gap="md">
            <Stack gap="xs">
              <Heading level={2} size="base">
                {tree.title}
              </Heading>
              {tree.body ? <Text className="whitespace-pre-wrap">{tree.body}</Text> : null}
            </Stack>
            <Actions actions={tree.actions} run={run} />
          </Stack>
        </Panel>
      );
    case "stack":
      return (
        <Stack gap="2xl">
          {tree.children.map((child, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: children are positional
            <Stack as="section" key={index} gap="md">
              {child.title ? (
                <Heading level={2} size="base">
                  {child.title}
                </Heading>
              ) : null}
              <ViewTree tree={child} run={run} onTerminal={onTerminal} />
            </Stack>
          ))}
        </Stack>
      );
  }
}

/** One term and its details, for a `DescriptionList`. */
export function FieldPair({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <DescriptionTerm>{label}</DescriptionTerm>
      <DescriptionDetails>{children}</DescriptionDetails>
    </>
  );
}
