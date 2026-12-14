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
  | "whoami"
>;

/**
 * Checks that a server and token work before a profile is saved: an
 * authenticated call, so a bad token fails here. Tests pass a fake.
 */
export type ServerProbe = (config: { apiUrl: string; apiToken: string }) => Promise<void>;
