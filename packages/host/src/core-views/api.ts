import type { LewdevApi } from "@lewdev/core";

/**
 * The slice of `LewdevApi` the built-in views use. Tests pass a fake with the
 * same shape instead of contacting a server. Grows as pages move onto views.
 */
export type CoreApi = Pick<
  LewdevApi,
  | "listSandboxes"
  | "getSandbox"
  | "createSandbox"
  | "getRuntimeAvailability"
  | "listSnapshots"
  | "getSnapshot"
  | "createSnapshot"
  | "registerSnapshot"
  | "deleteSnapshot"
>;
