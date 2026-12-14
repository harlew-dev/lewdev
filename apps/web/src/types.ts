import type { Action, Confirm, Tone, View } from "@lewdev/plugin-api";

export interface TabInfo {
  pluginId: string;
  viewId: string;
  title: string;
}

export interface SandboxActionInfo {
  pluginId: string;
  id: string;
  title: string;
  description: string | null;
  style: "default" | "primary" | "destructive";
  confirm: Confirm | null;
}

export interface Hello {
  version: string;
  profile: { name: string; apiUrl: string } | null;
  /** Every saved profile; tokens never leave the server. */
  profiles: { name: string; apiUrl: string }[];
  /** Why profiles can't be switched or added here, or null. */
  profilesLocked: string | null;
  connected: boolean;
  homeTabs: TabInfo[];
  sandboxTabs: TabInfo[];
  sandboxActions: SandboxActionInfo[];
}

export interface Sandbox {
  id: string;
  name?: string;
  image: string;
  status: string;
  cpu: number;
  memoryMB: number;
  diskGB: number;
  createdAt: string;
  publicURL?: string;
  runtime?: string;
  lastError?: string;
}

export interface Snapshot {
  title: string;
  tree: View | null;
  loading: boolean;
}

export type Params = Record<string, string | number | boolean>;

export interface Outcome {
  navigate?: { pluginId: string; viewId: string; params: Params; title: string };
  terminal?: { sandboxId: string; sessionId?: string };
  toast?: { message: string; tone: Tone };
  back?: boolean;
  home?: boolean;
  openSandbox?: string;
  switchProfile?: string;
  error?: string;
}

export type { Action, Tone, View };
