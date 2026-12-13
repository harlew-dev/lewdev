/**
 * `lewdev plugin …` and `lewdev <plugin> <command> …`.
 */
import { createInterface } from "node:readline/promises";

import { describeError, extractProfileFlag, LewdevApi, loadConfig } from "@lewdev/core";
import { type LockEntry, type PluginHost, readLock, setEnabled } from "@lewdev/host";

import { createPluginHost, installerFor, startPluginHost } from "./plugin-host";

export const PLUGIN_HELP = `Plugins:
  lewdev plugin list                 Installed plugins and their state
  lewdev plugin browse               Official plugins you can install
  lewdev plugin install <spec>       <name>, owner/repo, a folder (linked) or a .tgz
  lewdev plugin link <folder>        Load a plugin from a folder on every start
  lewdev plugin update [id]          Download newer versions (used on next start)
  lewdev plugin check                Look for updates now
  lewdev plugin rollback <id>        Go back to the previous version
  lewdev plugin enable|disable <id>
  lewdev plugin updates <id> auto|notify|off
  lewdev plugin remove <id> [--delete-data] [--yes]
  lewdev plugin settings <id> [key=value…]
  lewdev plugin secret <id> <key>    Reads the value from stdin; empty clears it
  lewdev <plugin> <command> [args…]  Run a plugin's command`;

interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
}

const defaultIo: Io = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

/** A loaded host for the selected profile; no API when lewdev isn't configured. */
export async function cliHost(profile?: string): Promise<PluginHost> {
  const loaded = await loadConfig(process.env, profile === undefined ? {} : { profile });
  const api = loaded.config ? LewdevApi.fromConfig(loaded.config) : null;
  const host = createPluginHost({
    api,
    profile: loaded.config
      ? { name: loaded.profile ?? "default", apiUrl: loaded.config.apiUrl }
      : null,
  });
  await startPluginHost(host);
  return host;
}

async function confirm(question: string): Promise<boolean> {
  if (process.stdin.isTTY !== true || process.stderr.isTTY !== true) return false;
  process.stderr.write(`${question} [y/N] `);
  const readline = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await readline.question("")).trim());
  } finally {
    readline.close();
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    process.stderr.write("Value (input hidden is not supported; paste and press enter): ");
    const readline = createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: false,
    });
    try {
      return (await readline.question("")).trim();
    } finally {
      readline.close();
    }
  }
  return (await new Response(Bun.stdin.stream()).text()).trim();
}

function need(arg: string | undefined, usage: string): string {
  if (!arg) throw new Error(`Usage: ${usage}`);
  return arg;
}

export async function runPluginCli(args: string[], io: Io = defaultIo): Promise<number> {
  const parsed = extractProfileFlag(args);
  const [command, ...rest] = parsed.args;
  let host: PluginHost | null = null;
  try {
    host = await cliHost(parsed.profile);
    const installer = installerFor(host);
    if (!installer) throw new Error("The plugin installer isn't available.");
    switch (command) {
      case undefined:
      case "help":
        io.stdout(`${PLUGIN_HELP}\n`);
        return 0;
      case "list": {
        const lock = await readLock(host.paths.lockFile);
        const infos = host.plugins().filter((info) => info.id !== "lewdev");
        if (infos.length === 0) {
          io.stdout("No plugins installed. Try `lewdev plugin browse`.\n");
          return 0;
        }
        for (const info of infos) {
          const entry: LockEntry | undefined = lock.plugins[info.id];
          const updates = entry ? ` updates:${entry.updates}` : "";
          const staged = entry?.staged ? ` (→ ${entry.staged.version} on next start)` : "";
          io.stdout(
            `${info.id.padEnd(16)} ${info.version.padEnd(10)} ${info.state.padEnd(9)} ${info.source}${updates}${staged}\n`,
          );
          if (info.reason && info.state !== "active")
            io.stdout(`${"".padEnd(16)} ${info.reason}\n`);
        }
        return 0;
      }
      case "browse": {
        for (const entry of await installer.browse()) {
          io.stdout(`${entry.id.padEnd(16)} ${entry.version.padEnd(10)} ${entry.description}\n`);
        }
        return 0;
      }
      case "install":
        io.stdout(`${await installer.install(need(rest[0], "lewdev plugin install <spec>"))}\n`);
        return 0;
      case "link":
        io.stdout(
          `${await installer.install(`link:${need(rest[0], "lewdev plugin link <folder>")}`)}\n`,
        );
        return 0;
      case "update":
        io.stdout(`${await installer.update(rest[0])}\n`);
        return 0;
      case "check": {
        const updates = await installer.checkUpdates({ force: true });
        if (updates.length === 0) io.stdout("Everything is up to date.\n");
        for (const u of updates) io.stdout(`${u.id}: ${u.current} → ${u.latest}\n`);
        return 0;
      }
      case "rollback":
        io.stdout(`${await installer.rollback(need(rest[0], "lewdev plugin rollback <id>"))}\n`);
        return 0;
      case "enable":
      case "disable": {
        const id = need(rest[0], `lewdev plugin ${command} <id>`);
        await setEnabled(host, id, command === "enable");
        io.stdout(
          `${command === "enable" ? "Enabled" : "Disabled"} ${id}. Restart lewdev to apply it.\n`,
        );
        return 0;
      }
      case "updates": {
        const id = need(rest[0], "lewdev plugin updates <id> auto|notify|off");
        const policy = rest[1];
        if (policy !== "auto" && policy !== "notify" && policy !== "off") {
          throw new Error("Usage: lewdev plugin updates <id> auto|notify|off");
        }
        await installer.setUpdates(id, policy);
        io.stdout(`${id}: updates ${policy}.\n`);
        return 0;
      }
      case "remove": {
        const id = need(
          rest.find((arg) => !arg.startsWith("--")),
          "lewdev plugin remove <id> [--delete-data] [--yes]",
        );
        const deleteData = rest.includes("--delete-data");
        if (!rest.includes("--yes")) {
          const question = `Remove ${id}${deleteData ? " and delete its settings, secrets and data" : ""}?`;
          if (!(await confirm(question))) {
            io.stderr(
              process.stdin.isTTY
                ? "Cancelled.\n"
                : `Refusing to remove ${id} without confirmation. Re-run with --yes.\n`,
            );
            return 1;
          }
        }
        io.stdout(`${await installer.remove(id, deleteData)}\n`);
        return 0;
      }
      case "settings": {
        const id = need(rest[0], "lewdev plugin settings <id> [key=value…]");
        const spec = host.settingsSpec(id);
        const pairs = rest.slice(1);
        if (pairs.length > 0) {
          const values: Record<string, string | boolean> = {};
          for (const pair of pairs) {
            const eq = pair.indexOf("=");
            if (eq <= 0) throw new Error(`Expected key=value, got ${pair}`);
            const key = pair.slice(0, eq);
            const raw = pair.slice(eq + 1);
            const kind = spec[key]?.type;
            if (!kind) throw new Error(`${id} has no setting ${key}.`);
            if (kind === "secret")
              throw new Error(`${key} is a secret; use \`lewdev plugin secret ${id} ${key}\`.`);
            values[key] = kind === "boolean" ? raw === "true" || raw === "1" || raw === "yes" : raw;
          }
          await host.setSettings(id, values);
        }
        const current = await host.getSettings(id);
        const secrets = await host.secretStatus(id);
        for (const [key, entry] of Object.entries(spec)) {
          const value =
            entry.type === "secret"
              ? secrets[key]
                ? "(set)"
                : "(not set)"
              : JSON.stringify(current[key] ?? null);
          io.stdout(`${key.padEnd(16)} ${value}\n`);
        }
        return 0;
      }
      case "secret": {
        const id = need(rest[0], "lewdev plugin secret <id> <key>");
        const key = need(rest[1], "lewdev plugin secret <id> <key>");
        if (host.settingsSpec(id)[key]?.type !== "secret")
          throw new Error(`${id} has no secret ${key}.`);
        const value = await readStdin();
        await host.setSecret(id, key, value === "" ? null : value);
        io.stdout(value === "" ? `Cleared ${id} ${key}.\n` : `Saved ${id} ${key}.\n`);
        return 0;
      }
      default:
        io.stderr(`Unknown plugin command: ${command}\n${PLUGIN_HELP}\n`);
        return 1;
    }
  } catch (error) {
    io.stderr(`${describeError(error)}\n`);
    return 1;
  } finally {
    await host?.dispose();
  }
}

/** `lewdev <plugin> <command>`: returns null when no plugin has that id. */
export async function runPluginCommand(args: string[], io: Io = defaultIo): Promise<number | null> {
  const parsed = extractProfileFlag(args);
  const [pluginId, ...rest] = parsed.args;
  if (!pluginId || !/^[a-z][a-z0-9-]{1,39}$/.test(pluginId)) return null;
  let host: PluginHost | null = null;
  try {
    host = await cliHost(parsed.profile);
    if (!host.plugins().some((info) => info.id === pluginId && info.id !== "lewdev")) return null;
    return await host.runCommand(pluginId, rest, io);
  } catch (error) {
    io.stderr(`${describeError(error)}\n`);
    return 1;
  } finally {
    await host?.dispose();
  }
}
