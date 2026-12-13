import type { LewdevApi } from "@lewdev/core";

/**
 * The slice of `LewdevApi` the host uses. Tests pass a fake with the same
 * shape instead of contacting a server.
 */
export type HostApi = Pick<
  LewdevApi,
  | "listSandboxes"
  | "getSandbox"
  | "exec"
  | "execStream"
  | "uploadFile"
  | "downloadFile"
  | "fileExists"
  | "makeDir"
  | "deleteFile"
  | "listSessions"
  | "createSession"
  | "deleteSession"
  | "sessionLog"
>;
