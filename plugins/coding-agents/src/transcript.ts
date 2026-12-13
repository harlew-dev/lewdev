/** Stored chunks → the transcript view's entries, and a conversation's state from its events. */
import type { Action, AgentEvent, JsonObject, TranscriptEntry } from "@lewdev/plugin-api";

import type { Chunk, ConversationStatus } from "./store.js";

/** A unified diff of two texts, by lines. Large inputs fall back to remove-all/add-all. */
export function unifiedDiff(path: string, oldText: string, newText: string, context = 3): string {
  const a = oldText === "" ? [] : oldText.replace(/\n$/, "").split("\n");
  const b = newText === "" ? [] : newText.replace(/\n$/, "").split("\n");
  const header = `--- ${oldText === "" ? "/dev/null" : `a/${path}`}\n+++ b/${path}\n`;
  let ops: { op: " " | "-" | "+"; line: string }[];
  if (a.length * b.length > 4_000_000) {
    ops = [
      ...a.map((line) => ({ op: "-" as const, line })),
      ...b.map((line) => ({ op: "+" as const, line })),
    ];
  } else {
    // Longest common subsequence, then walk it.
    const m = a.length;
    const n = b.length;
    const table = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      const row = table[i] as Uint32Array;
      const below = table[i + 1] as Uint32Array;
      for (let j = n - 1; j >= 0; j--) {
        row[j] =
          a[i] === b[j]
            ? (below[j + 1] as number) + 1
            : Math.max(below[j] as number, row[j + 1] as number);
      }
    }
    ops = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ op: " ", line: a[i] as string });
        i++;
        j++;
      } else if (
        ((table[i + 1] as Uint32Array)[j] as number) >= ((table[i] as Uint32Array)[j + 1] as number)
      ) {
        ops.push({ op: "-", line: a[i++] as string });
      } else {
        ops.push({ op: "+", line: b[j++] as string });
      }
    }
    while (i < m) ops.push({ op: "-", line: a[i++] as string });
    while (j < n) ops.push({ op: "+", line: b[j++] as string });
  }
  // Group changes into hunks with context lines around them.
  const hunks: string[] = [];
  let index = 0;
  while (index < ops.length) {
    while (index < ops.length && ops[index]?.op === " ") index++;
    if (index >= ops.length) break;
    let start = Math.max(0, index - context);
    let end = index;
    while (end < ops.length) {
      if (ops[end]?.op !== " ") {
        end++;
        continue;
      }
      let run = 0;
      while (end + run < ops.length && ops[end + run]?.op === " ") run++;
      if (end + run >= ops.length || run > context * 2) {
        end = Math.min(ops.length, end + context);
        break;
      }
      end += run;
    }
    let oldLine = 1;
    let newLine = 1;
    for (let k = 0; k < start; k++) {
      if (ops[k]?.op !== "+") oldLine++;
      if (ops[k]?.op !== "-") newLine++;
    }
    const slice = ops.slice(start, end);
    const oldCount = slice.filter((o) => o.op !== "+").length;
    const newCount = slice.filter((o) => o.op !== "-").length;
    hunks.push(
      `@@ -${oldCount ? oldLine : oldLine - 1},${oldCount} +${newCount ? newLine : newLine - 1},${newCount} @@\n${slice
        .map((o) => `${o.op}${o.line}`)
        .join("\n")}`,
    );
    index = end;
    start = end;
  }
  return hunks.length ? `${header}${hunks.join("\n")}\n` : "";
}

function promptText(prompt: unknown): string {
  if (typeof prompt === "string") return prompt;
  if (!Array.isArray(prompt)) return "";
  return prompt
    .map((block) => {
      const entry = block as JsonObject;
      if (entry.type === "text") return String(entry.text ?? "");
      if (entry.type === "resource_link") return `[${String(entry.name ?? entry.uri ?? "file")}]`;
      return `[${String(entry.type ?? "attachment")}]`;
    })
    .join("\n");
}

function summarizeInput(input: unknown): string {
  if (input === undefined || input === null) return "";
  if (typeof input !== "object") return String(input);
  const fields = input as JsonObject;
  for (const key of [
    "command",
    "cmd",
    "file_path",
    "path",
    "pattern",
    "query",
    "url",
    "description",
  ]) {
    const value = fields[key];
    if (typeof value === "string" && value) return value;
    if (Array.isArray(value) && value.length) return value.join(" ");
  }
  const json = JSON.stringify(input);
  return json.length > 300 ? `${json.slice(0, 300)}…` : json;
}

const TOOL_STATUSES = new Set(["pending", "in_progress", "completed", "failed", "unreported"]);

function answerLabel(data: JsonObject, options: { id: string; name: string }[]): string {
  if (data.by === "timeout") return "No answer in time";
  if (data.by === "turn_end") return "The turn ended first";
  if (data.declined) return "Declined";
  const option = options.find((o) => o.id === data.option);
  if (option) return option.name;
  if (data.answers) return JSON.stringify(data.answers);
  return "Answered";
}

/** The transcript of a conversation, oldest first. */
export function transcriptEntries(chunks: Chunk[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  const outputs = new Map<string, string>();
  const answers = new Map<string, JsonObject>();
  for (const chunk of chunks) {
    if (chunk.type === "tool_output")
      outputs.set(String(chunk.data.call_id), String(chunk.data.text ?? ""));
    if (chunk.type === "answered") answers.set(String(chunk.data.request), chunk.data);
  }
  for (const chunk of chunks) {
    const { data } = chunk;
    const id = `e${chunk.seq}`;
    switch (chunk.type) {
      case "started": {
        if (data.origin === "agent") break;
        const text = promptText(data.prompt);
        if (text) entries.push({ kind: "user", id, text, at: chunk.at });
        break;
      }
      case "text":
        if (data.text) entries.push({ kind: "agent", id, text: String(data.text) });
        break;
      case "reasoning":
        if (data.text) entries.push({ kind: "reasoning", id, text: String(data.text) });
        break;
      case "tool_call": {
        const status = String(data.status ?? "pending");
        const content = Array.isArray(data.content) ? (data.content as JsonObject[]) : [];
        const diff = content
          .filter((item) => item.type === "diff" && typeof item.path === "string")
          .map((item) => ({
            path: String(item.path),
            patch: unifiedDiff(
              String(item.path),
              String(item.old_text ?? ""),
              String(item.new_text ?? ""),
            ),
          }));
        const text = content
          .filter((item) => item.type === "text")
          .map((item) => String(item.text ?? ""))
          .join("\n");
        const output =
          outputs.get(String(data.call_id)) ??
          (typeof data.output === "string" ? data.output : text);
        const detail = [summarizeInput(data.input), output ? output.slice(-4000) : ""]
          .filter(Boolean)
          .join("\n\n");
        entries.push({
          kind: "tool",
          id: `tool-${String(data.call_id ?? chunk.seq)}`,
          title: String(data.title ?? data.kind ?? "Tool"),
          status: (TOOL_STATUSES.has(status) ? status : "pending") as "pending",
          ...(data.kind ? { toolKind: String(data.kind) } : {}),
          ...(detail ? { detail } : {}),
          ...(diff.length ? { diff } : {}),
        });
        break;
      }
      case "plan": {
        const items = Array.isArray(data.entries) ? (data.entries as JsonObject[]) : [];
        entries.push({
          kind: "plan",
          id,
          entries: items.map((item) => ({
            content: String(item.content ?? ""),
            status: String(item.status ?? ""),
          })),
        });
        break;
      }
      case "approval_request": {
        const request = String(data.request ?? "");
        const options = (Array.isArray(data.options) ? (data.options as JsonObject[]) : []).map(
          (option) => ({
            id: String(option.id),
            name: String(option.name ?? option.id),
            kind: String(option.kind ?? ""),
          }),
        );
        const answer = answers.get(request);
        const actions: Action[] = answer
          ? []
          : [
              ...options.map((option) => ({
                id: "reply",
                title: option.name,
                args: { request, option: option.id },
                style: option.kind.startsWith("allow")
                  ? ("primary" as const)
                  : ("default" as const),
              })),
              { id: "reply", title: "Decline", args: { request, decline: true } },
            ];
        entries.push({
          kind: "approval",
          id: `approval-${request}`,
          title: String(data.title ?? "The agent asks to go ahead"),
          options: actions,
          ...(answer ? { answer: answerLabel(answer, options) } : {}),
        });
        break;
      }
      case "question": {
        const request = String(data.request ?? "");
        const answer = answers.get(request);
        entries.push({
          kind: "question",
          id: `question-${request}`,
          text: String(data.text ?? "The agent has a question."),
          options: answer
            ? []
            : [
                { id: "answer", title: "Answer", args: { request }, style: "primary" },
                { id: "reply", title: "Decline", args: { request, decline: true } },
              ],
          ...(answer ? { answer: answerLabel(answer, []) } : {}),
        });
        break;
      }
      case "error":
        entries.push({
          kind: "notice",
          id,
          text: String(data.text ?? "Something went wrong."),
          tone: "error",
        });
        break;
      case "finished": {
        const reason = data.stop_reason;
        if (reason === "cancelled")
          entries.push({ kind: "notice", id, text: "Cancelled.", tone: "warn" });
        else if (reason === "max_tokens" || reason === "max_turn_requests") {
          entries.push({ kind: "notice", id, text: `Stopped: ${String(reason)}.`, tone: "warn" });
        } else if (reason === "refusal") {
          entries.push({ kind: "notice", id, text: "The agent refused.", tone: "warn" });
        }
        break;
      }
      case "mode":
        entries.push({ kind: "notice", id, text: `Mode: ${String(data.mode)}` });
        break;
      case "task":
        entries.push({
          kind: "notice",
          id,
          text: `Background task ${String(data.title ?? data.id ?? "")}: ${String(data.status ?? data.state ?? "")}`,
        });
        break;
      default:
        break;
    }
  }
  return entries;
}

/** A conversation's state after these events, from the state it was in. */
export function nextStatus(current: ConversationStatus, events: AgentEvent[]): ConversationStatus {
  let status = current;
  const open = new Set<string>();
  for (const event of events) {
    switch (event.type) {
      case "started":
        status = "running";
        break;
      case "approval_request":
      case "question":
        open.add(String(event.request));
        status = "waiting";
        break;
      case "answered":
        open.delete(String(event.request));
        if (status === "waiting" && open.size === 0) status = "running";
        break;
      case "finished":
        status = "idle";
        break;
      case "error":
        if (String(event.text ?? "").startsWith("The turn was cut short")) status = "interrupted";
        break;
      default:
        break;
    }
  }
  return status;
}

/** The text of the turn that just finished, for `turn.finished`. */
export function turnText(chunks: Chunk[], turn: number): string {
  return chunks
    .filter((chunk) => chunk.turn === turn && chunk.type === "text")
    .map((chunk) => String(chunk.data.text ?? ""))
    .join("\n\n");
}
