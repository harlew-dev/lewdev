import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { PERMISSIONS, PLUGIN_API_VERSION, type PluginManifest } from "@lewdev/plugin-api";

export const MANIFEST_FILE = "lewdev-plugin.json";

/** Plugin API versions this host can load. */
export const SUPPORTED_API_VERSIONS = [PLUGIN_API_VERSION] as const;

/** Command names plugins can't take. */
export const RESERVED_COMMANDS = new Set([
  "update",
  "ssh-proxy",
  "ls",
  "start",
  "stop",
  "delete",
  "ssh",
  "code",
  "exec",
  "plugin",
  "plugins",
  "serve",
  "help",
  "version",
]);

const ID = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION = /^\d+\.\d+\.\d+$/;

export class ManifestError extends Error {
  override name = "ManifestError";
}

function fail(message: string): never {
  throw new ManifestError(message);
}

function stringRecord(value: unknown, field: string): Record<string, string> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`${field} must be an object of version ranges.`);
  }
  const out: Record<string, string> = {};
  for (const [key, range] of Object.entries(value)) {
    if (!ID.test(key) || typeof range !== "string") {
      fail(`${field}.${key} must name a plugin id with a version range.`);
    }
    out[key] = range;
  }
  return out;
}

/** Checks a parsed manifest and returns it typed. */
export function validateManifest(raw: unknown): PluginManifest {
  if (typeof raw !== "object" || raw === null) {
    fail("The manifest must be a JSON object.");
  }
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== "string" || !ID.test(m.id)) {
    fail("id must be 2–40 lowercase letters, digits or -, starting with a letter.");
  }
  if (RESERVED_COMMANDS.has(m.id)) {
    fail(`id ${m.id} is reserved by lewdev.`);
  }
  if (typeof m.name !== "string" || m.name.trim() === "") {
    fail("name is required.");
  }
  if (typeof m.version !== "string" || !VERSION.test(m.version)) {
    fail("version must be MAJOR.MINOR.PATCH.");
  }
  if (typeof m.apiVersion !== "number" || !Number.isInteger(m.apiVersion)) {
    fail("apiVersion must be an integer.");
  }
  if (typeof m.main !== "string" || m.main.includes("..") || m.main.startsWith("/")) {
    fail("main must be a relative path inside the plugin.");
  }
  const permissions = m.permissions ?? [];
  if (!Array.isArray(permissions) || permissions.some((p) => !PERMISSIONS.includes(p))) {
    fail(`permissions may only list: ${PERMISSIONS.join(", ")}.`);
  }
  const network = m.network ?? [];
  if (!Array.isArray(network) || network.some((origin) => typeof origin !== "string")) {
    fail("network must be a list of origins.");
  }
  for (const origin of network as string[]) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      fail(`network origin ${origin} isn't a URL.`);
    }
    if (url.protocol !== "https:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      fail(`network origin ${origin} must use https.`);
    }
  }
  const engines = m.engines as { lewdev?: unknown } | undefined;
  if (engines !== undefined && (typeof engines !== "object" || engines === null)) {
    fail("engines must be an object.");
  }
  if (engines?.lewdev !== undefined && typeof engines.lewdev !== "string") {
    fail("engines.lewdev must be a version range.");
  }
  const provides = m.provides ?? [];
  if (!Array.isArray(provides) || provides.some((name) => typeof name !== "string")) {
    fail("provides must be a list of service names.");
  }

  const requires = stringRecord(m.requires, "requires");
  const uses = stringRecord(m.uses, "uses");
  return {
    id: m.id,
    name: m.name,
    version: m.version,
    ...(typeof m.description === "string" ? { description: m.description } : {}),
    apiVersion: m.apiVersion,
    ...(engines?.lewdev ? { engines: { lewdev: engines.lewdev as string } } : {}),
    main: m.main,
    permissions: permissions as PluginManifest["permissions"] & object,
    network: network as string[],
    ...(requires ? { requires } : {}),
    ...(uses ? { uses } : {}),
    provides: provides as string[],
    ...(typeof m.publicKey === "string" ? { publicKey: m.publicKey } : {}),
  };
}

export async function readManifest(dir: string): Promise<PluginManifest> {
  let text: string;
  try {
    text = await readFile(join(dir, MANIFEST_FILE), "utf8");
  } catch {
    throw new ManifestError(`${dir} has no ${MANIFEST_FILE}.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ManifestError(`${MANIFEST_FILE} in ${dir} is not valid JSON.`);
  }
  return validateManifest(raw);
}

export interface CompatibilityProblem {
  reason: string;
}

/** Why this lewdev can't load a plugin, or null when it can. */
export function compatibility(
  manifest: PluginManifest,
  lewdevVersion: string,
): CompatibilityProblem | null {
  if (!(SUPPORTED_API_VERSIONS as readonly number[]).includes(manifest.apiVersion)) {
    return {
      reason:
        manifest.apiVersion > PLUGIN_API_VERSION
          ? `${manifest.name} ${manifest.version} needs a newer lewdev (plugin API ${manifest.apiVersion}); run \`lewdev update\`.`
          : `${manifest.name} ${manifest.version} was built for an older plugin API (${manifest.apiVersion}); update the plugin.`,
    };
  }
  const range = manifest.engines?.lewdev;
  if (range && lewdevVersion !== "dev" && !Bun.semver.satisfies(lewdevVersion, range)) {
    return {
      reason: `${manifest.name} ${manifest.version} needs lewdev ${range}; this is ${lewdevVersion}.`,
    };
  }
  return null;
}
