import type { ActionContribution, ViewContribution } from "@lewdev/plugin-api";

import type { PluginHost } from "../host.js";
import { newSandboxViews } from "./new-sandbox.js";
import { profileViews } from "./profiles.js";
import { snapshotActions, snapshotViews } from "./snapshots.js";

/**
 * The pages the TUI and the web share, written against the view schema and
 * contributed by the built-in `lewdev` plugin. See .agents/plans/web-clone.md.
 */
export function coreViews(host: PluginHost): ViewContribution<never>[] {
  return [...snapshotViews(host), ...newSandboxViews(host), ...profileViews(host)];
}

export function coreActions(): ActionContribution[] {
  return [...snapshotActions()];
}

export type { CoreApi, ServerProbe } from "./api.js";
export { newProfileInput, profileOverride } from "./profiles.js";
export { SANDBOXES_CHANGED, SNAPSHOTS_CHANGED } from "./common.js";
