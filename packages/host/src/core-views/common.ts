import { describeError } from "@lewdev/core";
import { type FormValues, type Json, type MessageView, view } from "@lewdev/plugin-api";

import type { PluginHost } from "../host.js";
import type { CoreApi } from "./api.js";

/** Emitted when sandboxes are created, deleted or changed, so lists refresh. */
export const SANDBOXES_CHANGED = "lewdev.sandboxes.changed";
/** Emitted when snapshots are created or deleted. */
export const SNAPSHOTS_CHANGED = "lewdev.snapshots.changed";

export const NOT_CONNECTED: MessageView = view.message({
  title: "lewdev isn't connected to an AerolVM server.",
  body: "Run lewdev in a terminal to set up a profile.",
  tone: "warn",
});

/** The core API, or an error a view's action turns into a toast. */
export function requireCore(host: PluginHost): CoreApi {
  const core = host.core;
  if (!core) throw new Error("lewdev isn't connected to an AerolVM server.");
  return core;
}

/** A form value as trimmed text; missing and non-text values are empty. */
export function text(values: FormValues, id: string): string {
  const value = values[id];
  return typeof value === "string" ? value.trim() : "";
}

/** A form value as raw text, untrimmed (pasted files keep their whitespace). */
export function rawText(values: FormValues, id: string): string {
  const value = values[id];
  return typeof value === "string" ? value : "";
}

/** The form values an action got, or none. */
export function formValues(args: { values?: Json }): FormValues {
  const values = args.values;
  return values && typeof values === "object" && !Array.isArray(values)
    ? (values as FormValues)
    : {};
}

/** The error state a form re-renders with. */
export function formError(error: unknown): { error: string } {
  return { error: describeError(error) };
}

/** The first hook that cancels, as its message, or null. */
export async function hookRefusal(
  host: PluginHost,
  name: "snapshot.before" | "sandbox.beforeDelete",
  sandboxId: string,
): Promise<string | null> {
  const results = await host.runHook(name, { sandboxId });
  return results.find((entry) => entry.result.cancel)?.result.cancel ?? null;
}
