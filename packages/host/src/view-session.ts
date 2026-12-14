import { describeError } from "@lewdev/core";
import {
  type Action,
  type ActionResult,
  collectActions,
  type Json,
  type JsonObject,
  type TerminalTarget,
  type Tone,
  type View,
  type ViewParams,
} from "@lewdev/plugin-api";

import type { PluginHost, ViewRef } from "./host.js";

export const RETRY_ACTION = "__retry";
const RENDER_THROTTLE_MS = 80;

export interface ViewSnapshot {
  title: string;
  tree: View | null;
  loading: boolean;
}

export interface NavigateOutcome extends ViewRef {
  params: ViewParams;
  title: string;
}

/** What the frontend does after an action. */
export interface ActionOutcome {
  navigate?: NavigateOutcome;
  terminal?: TerminalTarget;
  toast?: { message: string; tone: Tone };
  back?: boolean;
  home?: boolean;
  openSandbox?: string;
  switchProfile?: string;
  error?: string;
}

/** The fields a frontend may add to an action's args: form values and a prompt's text. */
export interface ClientArgs {
  values?: Record<string, string | boolean | string[]>;
  text?: string;
}

let nextId = 1;

/**
 * One open view: its state, its last rendered tree, and the actions it
 * offers. Frontends subscribe to snapshots and send actions back by id.
 */
export class ViewSession {
  readonly id = `v${nextId++}`;
  readonly ref: ViewRef;
  readonly params: ViewParams;

  #host: PluginHost;
  #state: Json;
  #snapshot: ViewSnapshot;
  #listeners = new Set<(snapshot: ViewSnapshot) => void>();
  #cleanups: (() => void)[] = [];
  #closed = false;
  #rendering = false;
  #pending = false;
  #throttle: ReturnType<typeof setTimeout> | null = null;

  constructor(host: PluginHost, ref: ViewRef, params: ViewParams) {
    this.#host = host;
    this.ref = ref;
    this.params = params;
    const view = host.findView(ref);
    this.#state = (view?.contribution.initialState ?? null) as Json;
    this.#snapshot = { title: host.viewTitle(ref, params), tree: null, loading: true };

    for (const name of view?.contribution.watch ?? []) {
      this.#cleanups.push(host.events.on(name, () => this.invalidate()));
    }
    const every = view?.contribution.refreshEvery;
    if (every) {
      const timer = setInterval(() => this.invalidate(), Math.max(every, 500));
      this.#cleanups.push(() => clearInterval(timer));
    }
    void this.render();
  }

  get snapshot(): ViewSnapshot {
    return this.#snapshot;
  }

  subscribe(listener: (snapshot: ViewSnapshot) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#snapshot);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #publish(snapshot: ViewSnapshot): void {
    this.#snapshot = snapshot;
    for (const listener of [...this.#listeners]) {
      try {
        listener(snapshot);
      } catch {
        // A frontend's failure doesn't stop the others.
      }
    }
  }

  /** Re-renders soon, coalescing bursts of events. */
  invalidate(): void {
    if (this.#closed || this.#throttle) return;
    this.#throttle = setTimeout(() => {
      this.#throttle = null;
      void this.render();
    }, RENDER_THROTTLE_MS);
  }

  async render(): Promise<void> {
    if (this.#closed) return;
    if (this.#rendering) {
      this.#pending = true;
      return;
    }
    this.#rendering = true;
    const view = this.#host.findView(this.ref);
    const plugin = this.#host.plugin(this.ref.pluginId);
    let tree: View;
    if (!view || !plugin) {
      tree = {
        type: "message",
        title: "This view isn't available",
        body: `The ${this.ref.pluginId} plugin isn't loaded.`,
        tone: "error",
      };
    } else {
      try {
        tree = await view.contribution.render(plugin.ctx, this.#state as never, this.params);
      } catch (error) {
        tree = {
          type: "message",
          title: "Something went wrong",
          body: describeError(error),
          tone: "error",
          actions: [{ id: RETRY_ACTION, title: "Retry", shortcut: "r" }],
        };
      }
    }
    this.#rendering = false;
    if (this.#closed) return;
    this.#publish({ title: this.#host.viewTitle(this.ref, this.params), tree, loading: false });
    if (this.#pending) {
      this.#pending = false;
      void this.render();
    }
  }

  /** The action with this id in the current tree, if it offers one. */
  findAction(actionId: string, args?: JsonObject): Action | undefined {
    const tree = this.#snapshot.tree;
    if (!tree) return undefined;
    const matches = collectActions(tree).filter((action) => action.id === actionId);
    if (matches.length <= 1 || !args) return matches[0];
    // Several rows can share an action id with different args; pick the exact one.
    const key = JSON.stringify(args);
    return matches.find((action) => JSON.stringify(action.args ?? {}) === key) ?? matches[0];
  }

  /**
   * Runs an action the current tree offers. Only `values` and `text` come
   * from the client; everything else comes from the tree the plugin rendered.
   */
  async action(
    actionId: string,
    baseArgs: JsonObject | undefined,
    client: ClientArgs = {},
  ): Promise<ActionOutcome> {
    if (actionId === RETRY_ACTION) {
      await this.render();
      return {};
    }
    const action = this.findAction(actionId, baseArgs);
    if (!action) {
      return { error: "That action isn't available any more." };
    }
    if (action.disabled) {
      return { error: `${action.title} isn't available right now.` };
    }
    if (action.style === "destructive" && !action.confirm) {
      return {
        error: `${action.title} is destructive but the plugin gave it no confirmation, so it won't run.`,
      };
    }
    const args: JsonObject = { ...(action.args ?? {}) };
    if (client.values !== undefined) args.values = client.values as Json;
    if (client.text !== undefined) args.text = client.text;

    const plugin = this.#host.plugin(this.ref.pluginId);
    const view = this.#host.findView(this.ref);
    if (!plugin || !view) {
      return { error: `The ${this.ref.pluginId} plugin isn't loaded.` };
    }
    let result: ActionResult | undefined;
    try {
      const handler = view.contribution.onAction?.[actionId];
      if (handler) {
        result = await handler(plugin.ctx, this.#state as never, args, this.params);
      } else {
        const registered = this.#host.findAction(this.ref.pluginId, actionId);
        if (!registered) {
          return { error: `Nothing handles the action ${actionId}.` };
        }
        result = await registered.contribution.run(plugin.ctx, args, this.params);
      }
    } catch (error) {
      void this.render();
      return { error: describeError(error) };
    }
    return this.#apply(result);
  }

  #apply(result: ActionResult | undefined): ActionOutcome {
    const outcome: ActionOutcome = {};
    if (result?.state !== undefined) {
      this.#state = result.state;
    }
    void this.render();
    if (!result) return outcome;
    if (result.toast)
      outcome.toast = { message: result.toast.message, tone: result.toast.tone ?? "default" };
    if (result.terminal) outcome.terminal = result.terminal;
    if (result.back) outcome.back = true;
    if (result.home) outcome.home = true;
    if (result.openSandbox) outcome.openSandbox = result.openSandbox;
    if (result.switchProfile) outcome.switchProfile = result.switchProfile;
    if (result.navigate) {
      const [pluginId, viewId] = result.navigate.view.includes(":")
        ? (result.navigate.view.split(":", 2) as [string, string])
        : [this.ref.pluginId, result.navigate.view];
      const params: ViewParams = {
        ...(this.params.sandboxId ? { sandboxId: this.params.sandboxId } : {}),
        ...(this.params.sandboxLabel ? { sandboxLabel: this.params.sandboxLabel } : {}),
        ...(result.navigate.params ?? {}),
      };
      if (this.#host.findView({ pluginId, viewId })) {
        outcome.navigate = {
          pluginId,
          viewId,
          params,
          title: this.#host.viewTitle({ pluginId, viewId }, params),
        };
      } else {
        outcome.error = `There's no view ${pluginId}:${viewId}.`;
      }
    }
    return outcome;
  }

  close(): void {
    this.#closed = true;
    if (this.#throttle) clearTimeout(this.#throttle);
    for (const cleanup of this.#cleanups) cleanup();
    this.#listeners.clear();
  }
}

/** Runs a plugin-level action outside any view, e.g. from the sandbox page. */
export async function runPluginAction(
  host: PluginHost,
  pluginId: string,
  actionId: string,
  params: ViewParams,
  args: JsonObject = {},
): Promise<ActionOutcome> {
  const registered = host.findAction(pluginId, actionId);
  const plugin = host.plugin(pluginId);
  if (!registered || !plugin) {
    return { error: `The action ${pluginId}:${actionId} isn't available.` };
  }
  try {
    const result = await registered.contribution.run(plugin.ctx, args, params);
    const outcome: ActionOutcome = {};
    if (result?.toast)
      outcome.toast = { message: result.toast.message, tone: result.toast.tone ?? "default" };
    if (result?.terminal) outcome.terminal = result.terminal;
    if (result?.home) outcome.home = true;
    if (result?.openSandbox) outcome.openSandbox = result.openSandbox;
    if (result?.switchProfile) outcome.switchProfile = result.switchProfile;
    if (result?.navigate) {
      const [targetPlugin, viewId] = result.navigate.view.includes(":")
        ? (result.navigate.view.split(":", 2) as [string, string])
        : [pluginId, result.navigate.view];
      const navParams = { ...params, ...(result.navigate.params ?? {}) };
      outcome.navigate = {
        pluginId: targetPlugin,
        viewId,
        params: navParams,
        title: host.viewTitle({ pluginId: targetPlugin, viewId }, navParams),
      };
    }
    return outcome;
  } catch (error) {
    return { error: describeError(error) };
  }
}
