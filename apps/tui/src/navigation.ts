import type { ViewParams } from "@lewdev/plugin-api";

export interface SandboxPageTarget {
  id: string;
  label: string;
}

export type Page =
  | { kind: "sandboxes" }
  | { kind: "account" }
  | { kind: "connect" }
  | ({ kind: "sandbox" } & SandboxPageTarget)
  | ({ kind: "resize" } & SandboxPageTarget)
  | ({ kind: "lifecycle" } & SandboxPageTarget)
  | ({ kind: "ssh-details" } & SandboxPageTarget)
  | ({ kind: "setup-ssh" } & SandboxPageTarget)
  | ({ kind: "ssh-include"; purpose: "setup" | "vscode" } & SandboxPageTarget)
  | ({ kind: "add-ssh-key" } & SandboxPageTarget)
  | ({ kind: "remove-ssh-key" } & SandboxPageTarget)
  | ({ kind: "disable-ssh" } & SandboxPageTarget)
  | ({ kind: "reset-ssh" } & SandboxPageTarget)
  | ({ kind: "enable-public-ssh" } & SandboxPageTarget)
  | ({ kind: "vscode-directory" } & SandboxPageTarget)
  | ({ kind: "ports" } & SandboxPageTarget)
  | ({ kind: "open-port" } & SandboxPageTarget)
  | ({ kind: "custom-domains" } & SandboxPageTarget)
  | ({ kind: "add-custom-domain" } & SandboxPageTarget)
  | ({ kind: "remove-custom-domain"; hostname: string } & SandboxPageTarget)
  | ({ kind: "network-usage" } & SandboxPageTarget)
  | ({ kind: "network-limits" } & SandboxPageTarget)
  | ({ kind: "audit-log" } & SandboxPageTarget)
  | ({ kind: "files" } & SandboxPageTarget)
  | ({ kind: "delete-sandbox" } & SandboxPageTarget)
  | ({ kind: "trust-hosts" } & SandboxPageTarget)
  | ({ kind: "forget-host" } & SandboxPageTarget)
  | ({ kind: "sessions" } & SandboxPageTarget)
  | ({
      kind: "ssh-terminal";
      sessionId?: string;
      newSession?: boolean;
    } & SandboxPageTarget)
  | ({ kind: "session-log"; sessionId: string; sessionName: string } & SandboxPageTarget)
  | ({ kind: "kill-session"; sessionId: string; sessionName: string } & SandboxPageTarget)
  | ({
      kind: "plugin-view";
      pluginId: string;
      viewId: string;
      params: ViewParams;
      title: string;
    } & SandboxPageTarget)
  | {
      kind: "plugin-page";
      pluginId: string;
      viewId: string;
      params: ViewParams;
      title: string;
      /** Shown as a home tab rather than pushed as a page. */
      home?: boolean;
    };

export const ROOT_PAGE: Page = { kind: "sandboxes" };
export const ACCOUNT_PAGE: Page = { kind: "account" };

/** The tab-bar key of a home page, or null for pages that aren't home tabs. */
export function homeKey(page: Page): string | null {
  if (page.kind === "sandboxes" || page.kind === "account") {
    return page.kind;
  }
  if (page.kind === "plugin-page" && page.home) {
    return `plugin:${page.pluginId}:${page.viewId}`;
  }
  return null;
}

/** Moves along a home tab list that includes plugin tabs. */
export function nextHomeIn(pages: readonly Page[], currentKey: string, delta = 1): Page {
  const index = pages.findIndex((page) => homeKey(page) === currentKey);
  const base = Math.max(index, 0);
  const next = (base + delta + pages.length) % pages.length;
  return pages[next] ?? ROOT_PAGE;
}

const CRUMB_LABELS: Record<Page["kind"], string | null> = {
  sandboxes: "Sandboxes",
  account: "Account",
  connect: "Connect",
  sandbox: null,
  resize: "Resize",
  lifecycle: "Lifecycle",
  "ssh-details": "SSH settings",
  "setup-ssh": "Set up SSH",
  "ssh-include": "Allow SSH config",
  "add-ssh-key": "Add SSH key",
  "remove-ssh-key": "Remove SSH key",
  "disable-ssh": "Disable SSH",
  "reset-ssh": "Reset SSH",
  "enable-public-ssh": "Public TCP SSH",
  "vscode-directory": "Select directory",
  ports: "Ports",
  "open-port": "Open port",
  "custom-domains": "Custom domains",
  "add-custom-domain": "Add domain",
  "remove-custom-domain": "Remove domain",
  "network-usage": "Network usage",
  "network-limits": "Network limits",
  "audit-log": "Audit log",
  files: "Files",
  "delete-sandbox": "Delete sandbox",
  "trust-hosts": "Trust host keys",
  "forget-host": "Forget host key",
  sessions: "Sessions",
  "ssh-terminal": "Terminal",
  "session-log": "Session output",
  "kill-session": "Kill session",
  "plugin-view": null,
  "plugin-page": null,
};

export function currentPage(stack: Page[]): Page {
  return stack[stack.length - 1] ?? ROOT_PAGE;
}

export function pushPage(stack: Page[], page: Page): Page[] {
  return [...stack, page];
}

/** Removes the top page. Popping the root is a no-op. */
export function popPage(stack: Page[]): Page[] {
  return stack.length <= 1 ? stack : stack.slice(0, -1);
}

/**
 * Pushes a sandbox-scoped page. From the list this inserts the sandbox page
 * underneath so breadcrumbs name the sandbox and esc lands on it.
 */
export function pushSandboxScoped(stack: Page[], next: Page): Page[] {
  const target = pageSandbox(next);
  if (currentPage(stack).kind === "sandboxes" && target) {
    return pushPage(pushPage(stack, { kind: "sandbox", ...target }), next);
  }
  return pushPage(stack, next);
}

/** Every sandbox-scoped page carries the sandbox target; the others do not. */
export function pageSandbox(page: Page): SandboxPageTarget | null {
  switch (page.kind) {
    case "sandboxes":
    case "account":
    case "connect":
    case "plugin-page":
      return null;
    default:
      return { id: page.id, label: page.label };
  }
}

export function breadcrumbTrail(stack: Page[]): string[] {
  return stack.map((page) => {
    if (page.kind === "sandbox") {
      return page.label;
    }
    if (page.kind === "plugin-view" || page.kind === "plugin-page") {
      return page.title;
    }
    return CRUMB_LABELS[page.kind] ?? page.kind;
  });
}

/**
 * Leaves the terminal and lands on the sandbox page for that sandbox. If
 * the stack has no sandbox page, one is pushed so the user always ends up
 * where the session belongs.
 */
export function backFromTerminal(stack: Page[], target: SandboxPageTarget): Page[] {
  const popped = popPage(stack);
  const top = popped[popped.length - 1];
  if (top?.kind === "sandbox" && top.id === target.id) {
    return popped;
  }
  const index = popped.findIndex((page) => page.kind === "sandbox" && page.id === target.id);
  if (index >= 0) {
    return popped.slice(0, index + 1);
  }
  return pushPage(popped, { kind: "sandbox", ...target });
}
