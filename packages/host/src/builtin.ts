import {
  type Action,
  defineView,
  type FormField,
  type Json,
  type ListItem,
  type PluginDefinition,
  type PluginManifest,
  PLUGIN_API_VERSION,
  view,
} from "@lewdev/plugin-api";

import { coreActions, coreViews } from "./core-views/index.js";
import type { PluginHost, PluginInfo } from "./host.js";
import { readLock, writeLock } from "./lockfile.js";

export const BUILTIN_ID = "lewdev";

export const BUILTIN_MANIFEST: PluginManifest = {
  id: BUILTIN_ID,
  name: "lewdev",
  version: "0.0.0",
  apiVersion: PLUGIN_API_VERSION,
  main: "(built in)",
  permissions: [],
  provides: [],
};

/** Optional plugin management the host can do; filled in by the installer. */
export interface PluginAdmin {
  install?(spec: string): Promise<string>;
  update?(id?: string): Promise<string>;
  remove?(id: string, deleteData: boolean): Promise<string>;
  rollback?(id: string): Promise<string>;
  checkUpdates?(): Promise<{ id: string; current: string; latest: string }[]>;
  browse?(): Promise<{ id: string; name: string; description: string; version: string }[]>;
}

function stateBadge(info: PluginInfo) {
  switch (info.state) {
    case "active":
      return { text: "active", tone: "ok" as const };
    case "disabled":
      return { text: "disabled", tone: "muted" as const };
    case "failed":
      return { text: "failed", tone: "error" as const };
  }
}

export async function setEnabled(host: PluginHost, id: string, enabled: boolean): Promise<void> {
  const lock = await readLock(host.paths.lockFile);
  const entry = lock.plugins[id];
  if (!entry) {
    throw new Error(`${id} isn't in the lockfile.`);
  }
  if (!enabled) {
    const dependents = Object.entries(lock.plugins).filter(
      ([other, value]) =>
        other !== id && value.enabled && host.plugin(other)?.manifest.requires?.[id] !== undefined,
    );
    if (dependents.length > 0) {
      throw new Error(
        `${dependents.map(([other]) => other).join(", ")} require${dependents.length === 1 ? "s" : ""} ${id}; disable ${dependents.length === 1 ? "it" : "them"} first.`,
      );
    }
  }
  entry.enabled = enabled;
  await writeLock(host.paths.lockFile, lock);
}

/**
 * The Plugins tab, a page per plugin and its settings form. Built in, and
 * written against the same view schema as any plugin, so the TUI and the web
 * render it the same way.
 */
export function builtinPlugin(host: PluginHost, admin: PluginAdmin = {}): PluginDefinition {
  return {
    actions: coreActions(),
    views: [
      ...coreViews(host),
      defineView<{ updates: { id: string; latest: string }[] | null }>({
        id: "plugins",
        title: "Plugins",
        placement: "home-tab",
        order: 1000,
        initialState: { updates: null },
        watch: ["lewdev.plugins.changed"],
        render: (_ctx, state) => {
          const plugins = host.plugins().filter((info) => info.id !== BUILTIN_ID);
          const updates = new Map((state.updates ?? []).map((u) => [u.id, u.latest]));
          const items: ListItem[] = plugins.map((info) => ({
            id: info.id,
            title: info.name,
            subtitle: info.version,
            cells: [info.linked ? "linked" : info.source === "official" ? "official" : info.source],
            badges: [
              stateBadge(info),
              ...(updates.has(info.id)
                ? [{ text: `↑ ${updates.get(info.id)}`, tone: "accent" as const }]
                : []),
            ],
            actions: [{ id: "open", title: "Open", args: { id: info.id } }],
          }));
          const actions: Action[] = [];
          if (admin.browse)
            actions.push({ id: "browse", title: "Browse official plugins", shortcut: "b" });
          if (admin.install) actions.push({ id: "install", title: "Install…", shortcut: "i" });
          if (admin.checkUpdates)
            actions.push({ id: "check", title: "Check for updates", shortcut: "u" });
          return view.list({
            title: "Plugins",
            columns: [
              { title: "Plugin", width: 30 },
              { title: "Source", width: 12 },
            ],
            items,
            empty:
              "No plugins installed. Install one with `lewdev plugin install <name>`, or link a folder with `lewdev plugin link <path>`.",
            actions,
            note: "Changes to installed plugins apply the next time lewdev starts.",
          });
        },
        onAction: {
          open: (_ctx, _state, args) => ({
            navigate: { view: "plugin", params: { id: String(args.id) } },
          }),
          browse: () => ({ navigate: { view: "browse" } }),
          install: () => ({ navigate: { view: "install" } }),
          check: async (_ctx, state) => {
            const updates = (await admin.checkUpdates?.()) ?? [];
            return {
              state: { ...state, updates: updates.map((u) => ({ id: u.id, latest: u.latest })) },
              toast: {
                message:
                  updates.length === 0
                    ? "Every plugin is up to date."
                    : `${updates.length} update(s) available.`,
                tone: updates.length === 0 ? "ok" : "accent",
              },
            };
          },
        },
      }),
      defineView<null>({
        id: "plugin",
        title: (params) => String(params.id ?? "Plugin"),
        placement: "page",
        watch: ["lewdev.plugins.changed"],
        render: async (_ctx, _state, params) => {
          const id = String(params.id);
          const info = host.plugins().find((entry) => entry.id === id);
          if (!info) {
            return view.message({ title: `${id} isn't installed.`, tone: "warn" });
          }
          const manifest = host.plugin(id)?.manifest;
          const hasSettings = Object.keys(host.settingsSpec(id)).length > 0;
          const actions: Action[] = [];
          if (hasSettings)
            actions.push({ id: "settings", title: "Settings", shortcut: "s", args: { id } });
          if (!info.linked && info.source !== "builtin") {
            actions.push(
              info.state === "disabled"
                ? { id: "enable", title: "Enable", shortcut: "e", args: { id } }
                : { id: "disable", title: "Disable", shortcut: "d", args: { id } },
            );
          }
          if (admin.update && !info.linked)
            actions.push({ id: "update", title: "Update", shortcut: "u", args: { id } });
          if (admin.rollback && !info.linked)
            actions.push({ id: "rollback", title: "Roll back", args: { id } });
          if (admin.remove) {
            actions.push({
              id: "remove",
              title: "Remove",
              shortcut: "x",
              args: { id },
              style: "destructive",
              confirm: {
                title: `Remove ${info.name}?`,
                body: "Its code is deleted. Its settings, secrets and data are kept, so installing it again picks them up.",
                confirmLabel: "Remove",
              },
            });
          }
          return view.detail({
            title: info.name,
            fields: [
              { label: "Version", value: info.version },
              { label: "Status", value: info.state, tone: stateBadge(info).tone },
              ...(info.reason ? [{ label: "Why", value: info.reason, tone: "warn" as const }] : []),
              { label: "Source", value: info.source },
              { label: "Permissions", value: info.permissions.join(", ") || "none" },
              ...(manifest?.network?.length
                ? [{ label: "Network", value: manifest.network.join(", ") }]
                : []),
              ...(manifest?.requires
                ? [
                    {
                      label: "Requires",
                      value: Object.entries(manifest.requires)
                        .map(([k, v]) => `${k} ${v}`)
                        .join(", "),
                    },
                  ]
                : []),
            ],
            ...(info.description ? { markdown: info.description } : {}),
            actions,
          });
        },
        onAction: {
          settings: (_ctx, _state, args) => ({
            navigate: { view: "settings", params: { id: String(args.id) } },
          }),
          enable: async (_ctx, _state, args) => {
            await setEnabled(host, String(args.id), true);
            return { toast: { message: "Enabled. Restart lewdev to load it.", tone: "ok" } };
          },
          disable: async (_ctx, _state, args) => {
            await setEnabled(host, String(args.id), false);
            return { toast: { message: "Disabled. Restart lewdev to unload it.", tone: "ok" } };
          },
          update: async (_ctx, _state, args) => {
            const message = (await admin.update?.(String(args.id))) ?? "Nothing to do.";
            host.events.emit("lewdev.plugins.changed");
            return { toast: { message, tone: "ok" } };
          },
          rollback: async (_ctx, _state, args) => {
            const message = (await admin.rollback?.(String(args.id))) ?? "Nothing to do.";
            host.events.emit("lewdev.plugins.changed");
            return { toast: { message, tone: "ok" } };
          },
          remove: async (_ctx, _state, args) => {
            const message = (await admin.remove?.(String(args.id), false)) ?? "Nothing to do.";
            host.events.emit("lewdev.plugins.changed");
            return { toast: { message, tone: "ok" }, back: true };
          },
        },
      }),
      defineView<{ error: string | null }>({
        id: "settings",
        title: (params) => `${String(params.id)} settings`,
        placement: "page",
        initialState: { error: null },
        render: async (_ctx, state, params) => {
          const id = String(params.id);
          const spec = host.settingsSpec(id);
          const values = await host.getSettings(id);
          const secrets = await host.secretStatus(id);
          const fields: FormField[] = Object.entries(spec).map(([key, entry]): FormField => {
            const help = entry.help;
            switch (entry.type) {
              case "boolean":
                return {
                  kind: "boolean",
                  id: key,
                  label: entry.label,
                  value: values[key] === true,
                  ...(help ? { help } : {}),
                };
              case "select":
                return {
                  kind: "select",
                  id: key,
                  label: entry.label,
                  options: entry.options,
                  value:
                    typeof values[key] === "string"
                      ? (values[key] as string)
                      : (entry.default ?? entry.options[0]?.value ?? ""),
                  ...(help ? { help } : {}),
                };
              case "secret":
                return {
                  kind: "secret",
                  id: key,
                  label: entry.label,
                  value: "",
                  help: `${secrets[key] ? "Set. Leave empty to keep it" : "Not set"}.${help ? ` ${help}` : ""}`,
                };
              default:
                return {
                  kind: entry.type === "url" ? "url" : "text",
                  id: key,
                  label: entry.label,
                  value: typeof values[key] === "string" ? (values[key] as string) : "",
                  ...(help ? { help } : {}),
                };
            }
          });
          if (fields.length === 0) {
            return view.message({ title: "This plugin has no settings." });
          }
          return view.form({
            title: `${host.plugin(id)?.manifest.name ?? id} settings`,
            fields,
            submit: { id: "save", title: "Save", style: "primary" },
            ...(state.error ? { error: state.error } : {}),
          });
        },
        onAction: {
          save: async (_ctx, _state, args, params) => {
            const id = String(params.id);
            const spec = host.settingsSpec(id);
            const values = (args.values ?? {}) as Record<string, Json>;
            const plain: Record<string, Json> = {};
            for (const [key, entry] of Object.entries(spec)) {
              const value = values[key];
              if (value === undefined) continue;
              if (entry.type === "secret") {
                if (typeof value === "string" && value !== "") await host.setSecret(id, key, value);
                continue;
              }
              if (entry.type === "url" && typeof value === "string" && value !== "") {
                try {
                  const url = new URL(value);
                  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
                } catch {
                  return { state: { error: `${entry.label} must be an http(s) URL.` } };
                }
              }
              plain[key] = value;
            }
            await host.setSettings(id, plain);
            host.events.emit(`${id}.settings.changed`);
            return {
              state: { error: null },
              toast: { message: "Settings saved.", tone: "ok" },
              back: true,
            };
          },
        },
      }),
      defineView<null>({
        id: "browse",
        title: "Official plugins",
        placement: "page",
        render: async () => {
          let available: Awaited<ReturnType<NonNullable<PluginAdmin["browse"]>>>;
          try {
            available = (await admin.browse?.()) ?? [];
          } catch (error) {
            return view.message({
              title: "The official plugin list isn't available.",
              body: error instanceof Error ? error.message : String(error),
              tone: "warn",
            });
          }
          const installed = new Set(host.plugins().map((info) => info.id));
          return view.list({
            title: "Official plugins",
            columns: [
              { title: "Plugin", width: 28 },
              { title: "Version", width: 10 },
            ],
            items: available.map((entry) => ({
              id: entry.id,
              title: entry.name,
              subtitle: entry.description,
              cells: [entry.version],
              badges: installed.has(entry.id) ? [{ text: "installed", tone: "ok" as const }] : [],
              actions: installed.has(entry.id)
                ? [{ id: "open", title: "Open", args: { id: entry.id } }]
                : [{ id: "install-one", title: `Install ${entry.name}`, args: { spec: entry.id } }],
            })),
            empty: "The official plugin index couldn't be read.",
          });
        },
        onAction: {
          open: (_ctx, _state, args) => ({
            navigate: { view: "plugin", params: { id: String(args.id) } },
          }),
          "install-one": async (_ctx, _state, args) => {
            const message =
              (await admin.install?.(String(args.spec))) ?? "Installing isn't available.";
            host.events.emit("lewdev.plugins.changed");
            return { toast: { message, tone: "ok" } };
          },
        },
      }),
      defineView<null>({
        id: "run-action",
        title: (params) => String(params.title ?? "Confirm"),
        placement: "page",
        render: (_ctx, _state, params) => {
          const registered = host.findAction(String(params.plugin), String(params.action));
          if (!registered) {
            return view.message({ title: "This action isn't available.", tone: "warn" });
          }
          const confirm = registered.contribution.confirm;
          return view.message({
            title: confirm?.title ?? `${registered.contribution.title}?`,
            body: confirm?.body ?? registered.contribution.description ?? "",
            tone: registered.contribution.style === "destructive" ? "error" : "warn",
            actions: [
              {
                id: "run",
                title: confirm?.confirmLabel ?? registered.contribution.title,
                style: "primary",
                shortcut: "y",
              },
              { id: "cancel", title: "Cancel", shortcut: "n" },
            ],
          });
        },
        onAction: {
          cancel: () => ({ back: true }),
          run: async (_ctx, _state, _args, params) => {
            const pluginId = String(params.plugin);
            const registered = host.findAction(pluginId, String(params.action));
            const plugin = host.plugin(pluginId);
            if (!registered || !plugin)
              return { toast: { message: "This action isn't available.", tone: "error" } };
            const { plugin: _p, action: _a, title: _t, ...rest } = params;
            const result = await registered.contribution.run(plugin.ctx, {}, rest);
            if (result?.navigate && !result.navigate.view.includes(":")) {
              result.navigate = { ...result.navigate, view: `${pluginId}:${result.navigate.view}` };
            }
            return { ...(result ?? {}), back: !result?.navigate && !result?.terminal };
          },
        },
      }),
      defineView<{ error: string | null }>({
        id: "install",
        title: "Install a plugin",
        placement: "page",
        initialState: { error: null },
        render: (_ctx, state) =>
          view.form({
            title: "Install a plugin",
            fields: [
              {
                kind: "text",
                id: "spec",
                label: "Plugin",
                required: true,
                placeholder: "tasks, tasks@1.2.0, gh:owner/repo or a local path",
                help: "An official plugin by name, a GitHub repository with releases, or a folder or archive on this machine.",
              },
            ],
            submit: { id: "install", title: "Install", style: "primary" },
            ...(state.error ? { error: state.error } : {}),
          }),
        onAction: {
          install: async (_ctx, _state, args) => {
            const values = (args.values ?? {}) as Record<string, Json>;
            const spec = String(values.spec ?? "").trim();
            try {
              const message = (await admin.install?.(spec)) ?? "Installing isn't available.";
              host.events.emit("lewdev.plugins.changed");
              return { state: { error: null }, toast: { message, tone: "ok" }, back: true };
            } catch (error) {
              return { state: { error: error instanceof Error ? error.message : String(error) } };
            }
          },
        },
      }),
    ],
  };
}
