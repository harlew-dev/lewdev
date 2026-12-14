import type { Action, Confirm, FormValues } from "@lewdev/plugin-api";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import { Avatar } from "@/components/ui/avatar";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import {
  DescriptionDetails,
  DescriptionList,
  DescriptionTerm,
} from "@/components/ui/description-list";
import { EmptyState, ListSkeleton, Notice } from "@/components/ui/feedback";
import { Heading } from "@/components/ui/heading";
import { Icon, type IconName } from "@/components/ui/icon";
import { Inline, Stack } from "@/components/ui/layout";
import {
  Menu,
  MenuItem,
  MenuItemDescription,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { Navbar, NavbarGroup, NavbarLink, NavbarSpacer } from "@/components/ui/navbar";
import { PageHeader } from "@/components/ui/page-header";
import {
  Sidebar,
  SidebarButton,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarLabel,
  SidebarLink,
} from "@/components/ui/sidebar";
import { SidebarLayout } from "@/components/ui/sidebar-layout";
import { Skeleton } from "@/components/ui/skeleton";
import { Status } from "@/components/ui/status";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Code, Text, TextLink } from "@/components/ui/text";
import { toast as showToast } from "@/components/ui/toast";
import { go, href, parse, type Route } from "./route";
import type { ConnectionState, RpcClient } from "./rpc";
import type { Hello, Outcome, Params, Sandbox, SandboxActionInfo, Snapshot, Tone } from "./types";
import { ViewTree } from "./views";

// ---------------------------------------------------------------- context

interface BackLink {
  href: string;
  label: string;
}

interface AppContext {
  rpc: RpcClient;
  hello: Hello | null;
  /** The last list or sandbox page, for a plugin page's back link. */
  origin: BackLink;
  toast(message: string, tone?: Tone): void;
  confirm(confirm: Confirm, destructive: boolean): Promise<boolean>;
  /** Switches the server to a saved profile and reloads on the sandbox list. */
  switchProfile(name: string): Promise<void>;
}

const Ctx = createContext<AppContext | null>(null);

function useApp(): AppContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("No app context.");
  return ctx;
}

function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const update = () => setRoute(parse(window.location.hash));
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return route;
}

function sandboxLabel(sandbox: Sandbox): string {
  return sandbox.name ? `${sandbox.name}` : sandbox.id;
}

function isRunning(sandbox: Sandbox): boolean {
  return sandbox.status === "started" || sandbox.status === "running";
}

function statusTone(status: string): BadgeTone {
  if (status === "started" || status === "running") return "success";
  if (status === "error" || status === "failed") return "danger";
  if (status === "stopped") return "neutral";
  return "warning";
}

function SandboxStatus({ sandbox }: { sandbox: Sandbox }) {
  return <Badge tone={statusTone(sandbox.status)}>{sandbox.status}</Badge>;
}

function sizeLabel(sandbox: Sandbox): string {
  return `${sandbox.cpu} vCPU · ${Math.round(sandbox.memoryMB / 102.4) / 10} GB memory · ${sandbox.diskGB} GB disk`;
}

// ---------------------------------------------------------------- outcomes

function useOutcome(sandboxId?: string) {
  const { toast, switchProfile } = useApp();
  return useCallback(
    (outcome: Outcome) => {
      if (outcome.error) toast(outcome.error, "error");
      if (outcome.toast) toast(outcome.toast.message, outcome.toast.tone);
      if (outcome.switchProfile) {
        void switchProfile(outcome.switchProfile);
        return;
      }
      if (outcome.terminal) {
        go({
          kind: "terminal",
          sandboxId: outcome.terminal.sandboxId,
          ...(outcome.terminal.sessionId ? { sessionId: outcome.terminal.sessionId } : {}),
        });
        return;
      }
      if (outcome.openSandbox) {
        go({ kind: "sandbox", sandboxId: outcome.openSandbox, tab: "overview" });
        return;
      }
      if (outcome.home) {
        go({ kind: "sandboxes" });
        return;
      }
      if (outcome.navigate) {
        const params = { ...outcome.navigate.params };
        if (sandboxId && params.sandboxId === undefined) params.sandboxId = sandboxId;
        go({
          kind: "page",
          pluginId: outcome.navigate.pluginId,
          viewId: outcome.navigate.viewId,
          params,
          title: outcome.navigate.title,
        });
        return;
      }
      if (outcome.back) window.history.back();
    },
    [toast, switchProfile, sandboxId],
  );
}

// ---------------------------------------------------------------- plugin views

function PluginView({
  pluginId,
  viewId,
  params,
  onTitle,
}: {
  pluginId: string;
  viewId: string;
  params: Params;
  onTitle?: (title: string) => void;
}) {
  const { rpc, confirm, toast } = useApp();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const handleRef = useRef<string | null>(null);
  const sandboxId = typeof params.sandboxId === "string" ? params.sandboxId : undefined;
  const apply = useOutcome(sandboxId);
  const paramsKey = JSON.stringify(params);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reopen when the target changes
  useEffect(() => {
    let closed = false;
    let handle: string | null = null;
    setSnapshot(null);
    setError(null);
    const off = rpc.on("view.snapshot", (data) => {
      const event = data as { handle: string; snapshot: Snapshot };
      if (event.handle === handle) setSnapshot(event.snapshot);
    });
    rpc
      .call<{ handle: string; snapshot: Snapshot }>("view.open", { pluginId, viewId, params })
      .then((opened) => {
        handle = opened.handle;
        handleRef.current = opened.handle;
        if (closed) {
          void rpc.call("view.close", { handle }).catch(() => {});
          return;
        }
        setSnapshot(opened.snapshot);
      })
      .catch((e: Error) => !closed && setError(e.message));
    return () => {
      closed = true;
      off();
      if (handle) void rpc.call("view.close", { handle }).catch(() => {});
      handleRef.current = null;
    };
  }, [rpc, pluginId, viewId, paramsKey, attempt]);

  useEffect(() => {
    if (snapshot?.title) onTitle?.(snapshot.title);
  }, [snapshot?.title, onTitle]);

  const run = useCallback(
    async (action: Action, extra: { values?: FormValues; text?: string } = {}) => {
      const handle = handleRef.current;
      if (!handle) return;
      let confirmed = false;
      if (action.confirm) {
        if (!(await confirm(action.confirm, action.style === "destructive"))) return;
        confirmed = true;
      }
      try {
        const outcome = await rpc.call<Outcome>("view.action", {
          handle,
          actionId: action.id,
          args: action.args ?? {},
          ...extra,
          ...(confirmed ? { confirmed: true } : {}),
        });
        apply(outcome);
      } catch (e) {
        toast((e as Error).message, "error");
      }
    },
    [rpc, confirm, apply, toast],
  );

  const onTerminal = useCallback((sandbox: string, sessionId: string) => {
    go({ kind: "terminal", sandboxId: sandbox, sessionId });
  }, []);

  if (error)
    return (
      <Notice variant="error" onRetry={() => setAttempt((n) => n + 1)}>
        {error}
      </Notice>
    );
  if (!snapshot || (snapshot.loading && !snapshot.tree)) return <ListSkeleton label="Loading" />;
  if (!snapshot.tree)
    return <EmptyState title="Nothing to show" description="This view has no content yet." />;
  return <ViewTree tree={snapshot.tree} run={run} onTerminal={onTerminal} />;
}

// ---------------------------------------------------------------- terminal

/** xterm draws on a canvas, so it takes the theme's colours as resolved values. */
function terminalTheme(element: HTMLElement) {
  const style = getComputedStyle(element);
  return {
    background: style.backgroundColor,
    foreground: style.color,
    cursor: style.color,
    selectionBackground: style.borderColor,
  };
}

function TerminalPage({
  sandboxId,
  sessionId,
  newShell,
}: {
  sandboxId: string;
  sessionId?: string;
  newShell?: boolean;
}) {
  const { rpc } = useApp();
  const container = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<{ failed: boolean; text: string }>({
    failed: false,
    text: "Connecting…",
  });

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: getComputedStyle(element).fontFamily,
      fontSize: 13,
      theme: terminalTheme(element),
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    fit.fit();
    let tid: string | null = null;
    let disposed = false;
    const offs = [
      rpc.on("terminal.data", (data) => {
        const event = data as { tid: string; data: string };
        if (event.tid !== tid) return;
        const bytes = Uint8Array.from(atob(event.data), (c) => c.charCodeAt(0));
        term.write(bytes);
      }),
      rpc.on("terminal.exit", (data) => {
        const event = data as { tid: string; code: number };
        if (event.tid !== tid) return;
        setStatus({ failed: false, text: `Session ended (exit ${event.code}).` });
        tid = null;
      }),
      rpc.on("terminal.error", (data) => {
        const event = data as { tid: string; message: string };
        if (event.tid === tid) setStatus({ failed: true, text: event.message });
      }),
    ];
    rpc
      .call<{ tid: string; sessionId: string }>("terminal.open", {
        sandboxId,
        ...(sessionId ? { sessionId } : {}),
        ...(newShell ? { newShell: true } : {}),
        cols: term.cols,
        rows: term.rows,
      })
      .then((opened) => {
        if (disposed) {
          void rpc.call("terminal.close", { tid: opened.tid });
          return;
        }
        tid = opened.tid;
        setStatus({
          failed: false,
          text: `Session ${opened.sessionId}. Leaving this page detaches; the session keeps running.`,
        });
        term.focus();
      })
      .catch((e: Error) => setStatus({ failed: true, text: e.message }));
    const input = term.onData((data) => {
      if (tid) rpc.notify("terminal.input", { tid, data });
    });
    const resize = () => {
      fit.fit();
      if (tid) rpc.notify("terminal.resize", { tid, cols: term.cols, rows: term.rows });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => {
      disposed = true;
      observer.disconnect();
      input.dispose();
      for (const off of offs) off();
      if (tid) void rpc.call("terminal.close", { tid }).catch(() => {});
      term.dispose();
    };
  }, [rpc, sandboxId, sessionId, newShell]);

  return (
    <Stack gap="lg">
      <PageHeader
        back={{ href: href({ kind: "sandbox", sandboxId, tab: "overview" }), label: sandboxId }}
        title="Terminal"
        {...(status.failed ? {} : { description: status.text })}
        actions={
          <Button variant="outline" href={href({ kind: "terminal", sandboxId, newShell: true })}>
            <Icon name="plus" />
            New shell
          </Button>
        }
      />
      {status.failed ? <Notice variant="error">{status.text}</Notice> : null}
      <div
        ref={container}
        className="h-[calc(100dvh-16rem)] min-h-80 overflow-hidden rounded-container border border-shade-800 bg-shade-950 p-2 font-mono text-shade-100"
      />
    </Stack>
  );
}

// ---------------------------------------------------------------- sandboxes

function useSandboxes() {
  const { rpc, hello } = useApp();
  const [sandboxes, setSandboxes] = useState<Sandbox[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (!hello?.connected) return;
    rpc
      .call<Sandbox[]>("sandboxes.list")
      .then((list) => {
        setSandboxes(list);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [rpc, hello?.connected]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 10_000);
    return () => clearInterval(timer);
  }, [load]);
  return { sandboxes, error, reload: load };
}

/** The plugin id of lewdev's own pages, shared with the TUI. */
const BUILTIN_PLUGIN = "lewdev";

const BUILTIN_ICONS: Record<string, IconName> = { snapshots: "archive" };

/** The built-in New sandbox page, shared with the TUI. */
const NEW_SANDBOX_HREF = href({
  kind: "page",
  pluginId: BUILTIN_PLUGIN,
  viewId: "new-sandbox",
  params: {},
  title: "New sandbox",
});

function SandboxesPage() {
  const { hello } = useApp();
  const { sandboxes, error, reload } = useSandboxes();
  const connected = !hello || hello.connected;
  let body: ReactNode;
  if (hello && !hello.connected) {
    body = (
      <Notice variant="warning">
        lewdev has no AerolVM server set up. Run <Code>lewdev</Code> in a terminal to add one.
      </Notice>
    );
  } else if (error) {
    body = (
      <Notice variant="error" onRetry={reload}>
        {error}
      </Notice>
    );
  } else if (!sandboxes) {
    body = <ListSkeleton label="Loading sandboxes" rows={3} />;
  } else if (sandboxes.length === 0) {
    body = (
      <EmptyState
        title="No sandboxes yet"
        description="A sandbox is a small VM you can open a terminal in and run agents on."
        action={
          <Button href={NEW_SANDBOX_HREF}>
            <Icon name="plus" />
            New sandbox
          </Button>
        }
      />
    );
  } else {
    body = (
      <Table>
        <TableHead>
          <TableRow>
            <TableHeader>Name</TableHeader>
            <TableHeader hideBelow="md">Image</TableHeader>
            <TableHeader>Status</TableHeader>
            <TableHeader hideBelow="lg">Runtime</TableHeader>
            <TableHeader hideBelow="md">Size</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {sandboxes.map((sandbox) => (
            <TableRow
              key={sandbox.id}
              href={href({ kind: "sandbox", sandboxId: sandbox.id, tab: "overview" })}
              title={`Open ${sandboxLabel(sandbox)}`}
            >
              <TableCell>
                <Text as="div" tone="foreground" weight="medium">
                  {sandboxLabel(sandbox)}
                </Text>
                <Text as="div" size="sm" mono>
                  {sandbox.id}
                </Text>
              </TableCell>
              <TableCell hideBelow="md">{sandbox.image}</TableCell>
              <TableCell>
                <SandboxStatus sandbox={sandbox} />
              </TableCell>
              <TableCell hideBelow="lg">{sandbox.runtime || "—"}</TableCell>
              <TableCell hideBelow="md" tone="muted">
                {sizeLabel(sandbox)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }
  return (
    <Stack gap="xl">
      <PageHeader
        title="Sandboxes"
        description="Every sandbox on this AerolVM profile."
        {...(connected && sandboxes?.length
          ? {
              actions: (
                <Button href={NEW_SANDBOX_HREF}>
                  <Icon name="plus" />
                  New sandbox
                </Button>
              ),
            }
          : {})}
      />
      {body}
    </Stack>
  );
}

function useSandboxActions(sandbox: Sandbox, reload: () => void) {
  const { rpc, toast, confirm } = useApp();
  const apply = useOutcome(sandbox.id);
  const power = async (op: "start" | "stop" | "restart") => {
    if (op !== "start") {
      const ok = await confirm(
        {
          title: `${op === "stop" ? "Stop" : "Restart"} ${sandboxLabel(sandbox)}?`,
          body: "Running processes end.",
          confirmLabel: `${op === "stop" ? "Stop" : "Restart"} sandbox`,
        },
        false,
      );
      if (!ok) return;
    }
    try {
      await rpc.call("sandbox.power", { id: sandbox.id, op });
      toast(
        `${op === "start" ? "Started" : op === "stop" ? "Stopped" : "Restarted"} ${sandboxLabel(sandbox)}.`,
        "ok",
      );
      reload();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  const runAction = async (action: SandboxActionInfo) => {
    let confirmed = false;
    if (action.confirm) {
      if (!(await confirm(action.confirm, action.style === "destructive"))) return;
      confirmed = true;
    }
    try {
      apply(
        await rpc.call<Outcome>("action.run", {
          pluginId: action.pluginId,
          actionId: action.id,
          sandboxId: sandbox.id,
          ...(confirmed ? { confirmed: true } : {}),
        }),
      );
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  return { power, runAction };
}

/** The sandbox's actions, in the ⋯ menu beside its heading. */
function SandboxMenu({
  sandbox,
  power,
  runAction,
}: {
  sandbox: Sandbox;
  power: (op: "start" | "stop" | "restart") => Promise<void>;
  runAction: (action: SandboxActionInfo) => Promise<void>;
}) {
  const { hello } = useApp();
  const running = isRunning(sandbox);
  const pluginActions = hello?.sandboxActions ?? [];
  const safe = pluginActions.filter((action) => action.style !== "destructive");
  const destructive = pluginActions.filter((action) => action.style === "destructive");
  return (
    <Menu>
      <MenuTrigger variant="ghost" aria-label={`Actions for ${sandboxLabel(sandbox)}`}>
        <Icon name="more" />
      </MenuTrigger>
      <MenuPopup anchor="bottom end" minWidth="md">
        <MenuItem href={href({ kind: "terminal", sandboxId: sandbox.id, newShell: true })}>
          <Icon name="plus" />
          <MenuItemLabel>New shell</MenuItemLabel>
        </MenuItem>
        {running ? (
          <MenuItem onClick={() => void power("restart")}>
            <Icon name="refresh" />
            <MenuItemLabel>Restart sandbox</MenuItemLabel>
          </MenuItem>
        ) : (
          <MenuItem onClick={() => void power("start")}>
            <Icon name="play" />
            <MenuItemLabel>Start sandbox</MenuItemLabel>
          </MenuItem>
        )}
        {running ? (
          <MenuItem onClick={() => void power("stop")}>
            <Icon name="stop" />
            <MenuItemLabel>Stop sandbox</MenuItemLabel>
          </MenuItem>
        ) : null}
        {safe.length > 0 ? <MenuSeparator /> : null}
        {safe.map((action) => (
          <MenuItem key={`${action.pluginId}:${action.id}`} onClick={() => void runAction(action)}>
            <MenuItemLabel>{action.title}</MenuItemLabel>
          </MenuItem>
        ))}
        {destructive.length > 0 ? <MenuSeparator /> : null}
        {destructive.map((action) => (
          <MenuItem
            key={`${action.pluginId}:${action.id}`}
            variant="danger"
            onClick={() => void runAction(action)}
          >
            <MenuItemLabel>{action.title}</MenuItemLabel>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function Overview({ sandbox }: { sandbox: Sandbox }) {
  return (
    <Stack gap="lg">
      {sandbox.lastError ? <Notice variant="error">{sandbox.lastError}</Notice> : null}
      <DescriptionList>
        <DescriptionTerm>Status</DescriptionTerm>
        <DescriptionDetails>
          <SandboxStatus sandbox={sandbox} />
        </DescriptionDetails>
        <DescriptionTerm>ID</DescriptionTerm>
        <DescriptionDetails>
          <Code>{sandbox.id}</Code>
        </DescriptionDetails>
        <DescriptionTerm>Image</DescriptionTerm>
        <DescriptionDetails>{sandbox.image}</DescriptionDetails>
        <DescriptionTerm>Runtime</DescriptionTerm>
        <DescriptionDetails>{sandbox.runtime || "—"}</DescriptionDetails>
        <DescriptionTerm>Size</DescriptionTerm>
        <DescriptionDetails>{sizeLabel(sandbox)}</DescriptionDetails>
        {sandbox.publicURL ? (
          <>
            <DescriptionTerm>Public URL</DescriptionTerm>
            <DescriptionDetails>
              <TextLink href={sandbox.publicURL} target="_blank" rel="noreferrer noopener">
                {sandbox.publicURL}
              </TextLink>
            </DescriptionDetails>
          </>
        ) : null}
      </DescriptionList>
    </Stack>
  );
}

function SandboxPage({ sandboxId, tab }: { sandboxId: string; tab: string }) {
  const { rpc, hello } = useApp();
  const [sandbox, setSandbox] = useState<Sandbox | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    rpc
      .call<Sandbox>("sandbox.get", { id: sandboxId })
      .then((value) => {
        setSandbox(value);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [rpc, sandboxId]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 10_000);
    return () => clearInterval(timer);
  }, [load]);
  const back = { href: href({ kind: "sandboxes" }), label: "Sandboxes" };
  if (error)
    return (
      <Stack gap="xl">
        <PageHeader back={back} title={sandboxId} />
        <Notice variant="error" onRetry={load}>
          {error}
        </Notice>
      </Stack>
    );
  if (!sandbox)
    return (
      <Stack gap="xl">
        <PageHeader back={back} title={<Skeleton className="h-8 w-48" />} />
        <ListSkeleton label="Loading the sandbox" />
      </Stack>
    );
  return <SandboxDetail sandbox={sandbox} tab={tab} reload={load} hello={hello} back={back} />;
}

function SandboxDetail({
  sandbox,
  tab,
  reload,
  hello,
  back,
}: {
  sandbox: Sandbox;
  tab: string;
  reload: () => void;
  hello: Hello | null;
  back: { href: string; label: string };
}) {
  const { power, runAction } = useSandboxActions(sandbox, reload);
  const tabs = [{ key: "overview", title: "Overview" }].concat(
    (hello?.sandboxTabs ?? []).map((t) => ({ key: `${t.pluginId}:${t.viewId}`, title: t.title })),
  );
  const pluginTab = hello?.sandboxTabs.find((t) => `${t.pluginId}:${t.viewId}` === tab);
  return (
    <Stack gap="xl">
      <div>
        <PageHeader
          back={back}
          title={sandboxLabel(sandbox)}
          meta={<SandboxStatus sandbox={sandbox} />}
          actions={
            <>
              <SandboxMenu sandbox={sandbox} power={power} runAction={runAction} />
              <Button href={href({ kind: "terminal", sandboxId: sandbox.id })}>
                <Icon name="terminal" />
                Open terminal
              </Button>
            </>
          }
        />
        {/* PageTabs writes `?tab=` links; this app routes on the hash, so the
            tabs are the same Navbar links with hash routes. */}
        <Navbar aria-label="Sandbox sections" className="mt-4">
          <NavbarGroup className="-ms-2">
            {tabs.map((t) => (
              <NavbarLink
                key={t.key}
                href={href({ kind: "sandbox", sandboxId: sandbox.id, tab: t.key })}
                current={t.key === tab}
              >
                {t.title}
              </NavbarLink>
            ))}
          </NavbarGroup>
        </Navbar>
      </div>
      {pluginTab ? (
        <PluginView
          key={tab}
          pluginId={pluginTab.pluginId}
          viewId={pluginTab.viewId}
          params={{ sandboxId: sandbox.id, sandboxLabel: sandboxLabel(sandbox) }}
        />
      ) : (
        <Overview sandbox={sandbox} />
      )}
    </Stack>
  );
}

function PageView({ route }: { route: Extract<Route, { kind: "page" }> }) {
  const [title, setTitle] = useState(route.title);
  const { origin } = useApp();
  return (
    <Stack gap="xl">
      <PageHeader back={origin} title={title} />
      <PluginView
        pluginId={route.pluginId}
        viewId={route.viewId}
        params={route.params}
        onTitle={setTitle}
      />
    </Stack>
  );
}

// ---------------------------------------------------------------- shell

function ConnectionStatus({ hello, state }: { hello: Hello | null; state: ConnectionState }) {
  if (state !== "open") {
    return (
      <Status
        variant="plain"
        state={state === "connecting" ? "active" : "waiting"}
        label="lewdev"
        activity={state === "connecting" ? "Connecting…" : "Reconnecting…"}
      />
    );
  }
  // The profile is in the menu at the top; the foot says which lewdev and whether it's connected.
  return (
    <Inline gap="sm" wrap={false}>
      <Text size="sm" tone="foreground" weight="medium">
        lewdev
      </Text>
      {hello?.version ? <Badge>{hello.version}</Badge> : null}
      {hello?.profile ? (
        <Badge tone="success">Connected</Badge>
      ) : (
        <Badge tone="warning">Not connected</Badge>
      )}
    </Inline>
  );
}

const PROFILE_SETTINGS_HREF = href({
  kind: "page",
  pluginId: BUILTIN_PLUGIN,
  viewId: "profile",
  params: {},
  title: "Profile settings",
});

const NEW_PROFILE_HREF = href({
  kind: "page",
  pluginId: BUILTIN_PLUGIN,
  viewId: "new-profile",
  params: {},
  title: "New profile",
});

function profileInitials(name: string): string {
  return (
    name
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 2)
      .toUpperCase() || "?"
  );
}

/** The sidebar's top: the profile in use, and a menu to manage or switch it. */
function ProfileMenu({ hello }: { hello: Hello | null }) {
  const { switchProfile } = useApp();
  const current = hello?.profile ?? null;
  const locked = hello?.profilesLocked ?? null;
  const profiles = hello?.profiles ?? [];
  return (
    <Menu>
      <MenuTrigger as={SidebarButton}>
        <Avatar initials={current ? profileInitials(current.name) : "?"} size={32} />
        <SidebarLabel>{current?.name ?? "No profile"}</SidebarLabel>
        <Icon name="chevron-up-down" data-slot="icon" />
      </MenuTrigger>
      <MenuPopup minWidth="md" anchor="bottom start">
        <MenuItem href={PROFILE_SETTINGS_HREF}>
          <Icon name="settings" />
          <MenuItemLabel>Profile settings</MenuItemLabel>
        </MenuItem>
        {profiles.length > 0 ? <MenuSeparator /> : null}
        {profiles.map((profile) => {
          const isCurrent = profile.name === current?.name;
          return (
            <MenuItem
              key={profile.name}
              selected={isCurrent}
              disabled={locked !== null && !isCurrent}
              onClick={() => {
                if (!isCurrent) void switchProfile(profile.name);
              }}
            >
              <Avatar initials={profileInitials(profile.name)} size={24} />
              <MenuItemLabel>{profile.name}</MenuItemLabel>
              <MenuItemDescription>{hostOf(profile.apiUrl)}</MenuItemDescription>
            </MenuItem>
          );
        })}
        {locked === null ? (
          <>
            <MenuSeparator />
            <MenuItem href={NEW_PROFILE_HREF}>
              <Icon name="plus" />
              <MenuItemLabel>New profile</MenuItemLabel>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function hostOf(apiUrl: string): string {
  try {
    return new URL(apiUrl).host;
  } catch {
    return apiUrl;
  }
}

function AppSidebar({
  route,
  hello,
  state,
}: {
  route: Route;
  hello: Hello | null;
  state: ConnectionState;
}) {
  const isHome = (pluginId: string, viewId: string) =>
    route.kind === "home" && route.pluginId === pluginId && route.viewId === viewId;
  // The built-in pages (Snapshots, …) sit with Sandboxes; the Plugins page with the plugins.
  const isBuiltIn = (tab: { pluginId: string; viewId: string }) =>
    tab.pluginId === BUILTIN_PLUGIN && tab.viewId !== "plugins";
  const builtInTabs = (hello?.homeTabs ?? []).filter(isBuiltIn);
  const homeTabs = (hello?.homeTabs ?? []).filter((tab) => !isBuiltIn(tab));
  return (
    <Sidebar>
      <SidebarHeader>
        <ProfileMenu hello={hello} />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarLink
            href={href({ kind: "sandboxes" })}
            current={
              route.kind === "sandboxes" || route.kind === "sandbox" || route.kind === "terminal"
            }
          >
            <Icon name="server" />
            <SidebarLabel>Sandboxes</SidebarLabel>
          </SidebarLink>
          {builtInTabs.map((tab) => (
            <SidebarLink
              key={tab.viewId}
              href={href({ kind: "home", pluginId: tab.pluginId, viewId: tab.viewId })}
              current={isHome(tab.pluginId, tab.viewId)}
            >
              <Icon name={BUILTIN_ICONS[tab.viewId] ?? "list"} />
              <SidebarLabel>{tab.title}</SidebarLabel>
            </SidebarLink>
          ))}
        </SidebarGroup>
        {homeTabs.length > 0 ? (
          <SidebarGroup label="Plugins">
            {homeTabs.map((tab) => (
              <SidebarLink
                key={`${tab.pluginId}:${tab.viewId}`}
                href={href({ kind: "home", pluginId: tab.pluginId, viewId: tab.viewId })}
                current={isHome(tab.pluginId, tab.viewId)}
              >
                <Icon name="puzzle" />
                <SidebarLabel>{tab.title}</SidebarLabel>
              </SidebarLink>
            ))}
          </SidebarGroup>
        ) : null}
      </SidebarContent>
      <SidebarFooter>
        <SidebarInset>
          <ConnectionStatus hello={hello} state={state} />
        </SidebarInset>
      </SidebarFooter>
    </Sidebar>
  );
}

function Main({ route }: { route: Route }) {
  const { hello } = useApp();
  switch (route.kind) {
    case "sandboxes":
      return <SandboxesPage />;
    case "home": {
      const tab = hello?.homeTabs.find(
        (t) => t.pluginId === route.pluginId && t.viewId === route.viewId,
      );
      return (
        <Stack gap="xl">
          <PageHeader title={tab?.title ?? route.viewId} />
          <PluginView
            key={`${route.pluginId}:${route.viewId}`}
            pluginId={route.pluginId}
            viewId={route.viewId}
            params={{}}
          />
        </Stack>
      );
    }
    case "sandbox":
      return <SandboxPage sandboxId={route.sandboxId} tab={route.tab} />;
    case "terminal":
      return (
        <TerminalPage
          key={`${route.sandboxId}/${route.sessionId ?? ""}/${route.newShell ? "new" : ""}`}
          sandboxId={route.sandboxId}
          {...(route.sessionId ? { sessionId: route.sessionId } : {})}
          {...(route.newShell ? { newShell: true } : {})}
        />
      );
    case "page":
      return <PageView key={href(route)} route={route} />;
  }
}

interface PendingConfirm {
  confirm: Confirm;
  destructive: boolean;
  resolve: (ok: boolean) => void;
}

export function App({ rpc }: { rpc: RpcClient }) {
  const route = useRoute();
  const [hello, setHello] = useState<Hello | null>(null);
  const [state, setState] = useState<ConnectionState>(rpc.state);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  // The dialog keeps its last question while it animates closed.
  const [shown, setShown] = useState<PendingConfirm | null>(null);

  const toast = useCallback((message: string, tone: Tone = "default") => {
    if (tone === "error") showToast.error(message, { duration: 8000 });
    else showToast.success(message);
  }, []);

  const confirm = useCallback(
    (value: Confirm, destructive: boolean) =>
      new Promise<boolean>((resolve) => {
        const next = { confirm: value, destructive, resolve };
        setPending(next);
        setShown(next);
      }),
    [],
  );

  // The dialog calls onClose after a confirm too; a settled promise ignores it.
  const answer = (ok: boolean) => {
    setPending((current) => {
      current?.resolve(ok);
      return null;
    });
  };

  useEffect(() => {
    const offState = rpc.onState((next) => {
      setState(next);
      if (next === "open") {
        rpc.call<Hello>("hello").then(setHello, (e: Error) => toast(e.message, "error"));
      }
    });
    // The socket may have opened before this effect subscribed.
    setState(rpc.state);
    if (rpc.state === "open") rpc.call<Hello>("hello").then(setHello, () => {});
    const offToast = rpc.on("toast", (data) => {
      const event = data as { message: string; tone: Tone };
      toast(event.message, event.tone);
    });
    return () => {
      offState();
      offToast();
    };
  }, [rpc, toast]);

  const [origin, setOrigin] = useState<BackLink>({
    href: href({ kind: "sandboxes" }),
    label: "Sandboxes",
  });
  useEffect(() => {
    if (route.kind === "sandboxes") setOrigin({ href: href(route), label: "Sandboxes" });
    else if (route.kind === "sandbox") setOrigin({ href: href(route), label: route.sandboxId });
    else if (route.kind === "home") {
      const tab = hello?.homeTabs.find(
        (t) => t.pluginId === route.pluginId && t.viewId === route.viewId,
      );
      setOrigin({ href: href(route), label: tab?.title ?? route.viewId });
    }
  }, [route, hello]);

  const switchProfile = useCallback(
    async (name: string) => {
      try {
        await rpc.call("profile.switch", { name });
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), "error");
        return;
      }
      // Every view and terminal belonged to the old profile: start afresh.
      window.location.hash = href({ kind: "sandboxes" });
      window.location.reload();
    },
    [rpc, toast],
  );

  const ctx: AppContext = { rpc, hello, origin, toast, confirm, switchProfile };
  return (
    <Ctx.Provider value={ctx}>
      <SidebarLayout
        navbar={
          <Navbar>
            <NavbarSpacer />
            <Heading level={2} size="sm">
              lewdev
            </Heading>
          </Navbar>
        }
        sidebar={<AppSidebar route={route} hello={hello} state={state} />}
        storageKey="lewdev:sidebar"
        pathname={window.location.hash}
      >
        <Main route={route} />
      </SidebarLayout>
      <ConfirmationDialog
        open={pending !== null}
        onClose={() => answer(false)}
        title={shown?.confirm.title ?? ""}
        description={shown?.confirm.body ?? ""}
        confirm={shown?.confirm.confirmLabel ?? "Continue"}
        variant={shown?.destructive ? "danger" : "default"}
        onConfirm={async () => answer(true)}
      />
    </Ctx.Provider>
  );
}
