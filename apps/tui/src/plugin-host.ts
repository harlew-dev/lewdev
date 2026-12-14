import { isStandaloneBuild, type LewdevApi } from "@lewdev/core";
import { resolve } from "node:path";

import {
  type AvailableUpdate,
  CompanionManager,
  type CompanionSource,
  Installer,
  localCompanionSource,
  PluginHost,
  type PluginInfo,
  releaseCompanionSource,
} from "@lewdev/host";

import { VERSION } from "./version";

export interface CreateHostOptions {
  api: LewdevApi | null;
  profile: { name: string; apiUrl: string } | null;
  env?: Record<string, string | undefined>;
}

/**
 * The version plugins are checked against. Running from source is always the
 * newest code, so it skips the `engines` check.
 */
export const HOST_VERSION = isStandaloneBuild() ? VERSION : "dev";

/** Extra plugin folders for development: `LEWDEV_PLUGIN_DIRS=/a:/b`. */
function extraDirs(env: Record<string, string | undefined>): string[] {
  const raw = env.LEWDEV_PLUGIN_DIRS?.trim();
  if (!raw) return [];
  const separator = process.platform === "win32" ? ";" : ":";
  return raw
    .split(separator)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

/**
 * The one way the TUI, the CLI and `serve` make a plugin host, so each gets
 * the same plugins, installer and sandbox companion.
 */
export function createPluginHost(options: CreateHostOptions): PluginHost {
  const env = options.env ?? process.env;
  const host = new PluginHost({
    version: HOST_VERSION,
    api: options.api,
    core: options.api,
    profile: options.profile,
    env,
    extraPluginDirs: extraDirs(env),
  });
  const installer = new Installer({ version: HOST_VERSION, env });
  host.setAdmin(installer);
  installers.set(host, installer);
  if (options.api) {
    const companions = new CompanionManager({
      api: options.api,
      source: companionSource(host),
      host,
    });
    host.setCompanions(companions);
    managers.set(host, companions);
  }
  return host;
}

const managers = new WeakMap<PluginHost, CompanionManager>();

/** The companion manager of a host, to forget a deleted sandbox or close channels. */
export function companionsFor(host: PluginHost): CompanionManager | undefined {
  return managers.get(host);
}

/**
 * Released lewdev installs the lewdev-sandbox attached to its own release;
 * running from source uses sandbox/build.sh's output, or LEWDEV_SANDBOX_DIR.
 */
function companionSource(host: PluginHost): CompanionSource {
  const env = process.env;
  if (env.LEWDEV_SANDBOX_DIR) return localCompanionSource(env.LEWDEV_SANDBOX_DIR);
  if (!isStandaloneBuild()) {
    return localCompanionSource(resolve(import.meta.dir, "../../../dist/sandbox"));
  }
  return releaseCompanionSource({ version: VERSION, cacheDir: host.paths.cacheDir });
}

const installers = new WeakMap<PluginHost, Installer>();

export function installerFor(host: PluginHost): Installer | undefined {
  return installers.get(host);
}

/** Whether launch-time plugin update checks are off (`LEWDEV_NO_PLUGIN_UPDATES=1`, or a dev build). */
export function pluginUpdatesDisabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.LEWDEV_NO_PLUGIN_UPDATES === "1" || env.LEWDEV_NO_UPDATE_CHECK === "1";
}

/**
 * Promotes updates staged last time, then loads. Never throws for a staging
 * problem: a failed promotion leaves the current versions in place.
 */
export async function startPluginHost(
  host: PluginHost,
): Promise<{ infos: PluginInfo[]; promoted: string[] }> {
  const installer = installers.get(host);
  const promoted = installer ? await installer.promoteStaged().catch(() => []) : [];
  const infos = await host.load();
  return { infos, promoted };
}

/**
 * The launch-time check: at most every few hours, cached. Plugins set to
 * `auto` are downloaded and staged for the next start; the rest are reported.
 */
export async function backgroundPluginUpdates(
  host: PluginHost,
  env: Record<string, string | undefined> = process.env,
): Promise<AvailableUpdate[]> {
  const installer = installers.get(host);
  if (!installer || pluginUpdatesDisabled(env)) return [];
  return installer.checkUpdates().catch(() => []);
}
