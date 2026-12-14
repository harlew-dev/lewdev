/**
 * Where plugin releases come from, and how they're verified.
 *
 * Official plugins: a signed index (index.json + index.json.sig) attached to
 * the rolling `plugins` release of harlew-dev/lewdev. The signature is
 * Ed25519 over "lewdev-plugins index\n" + the index bytes, made with the
 * lewdev release key; the prefix keeps it from ever verifying as a lewdev
 * release (whose message starts "lewdev-release v"). Each entry carries its
 * archive's SHA-256, and `generatedAt` must never go backwards, so an old
 * index can't be replayed to downgrade plugins.
 *
 * Third-party plugins (`gh:owner/repo`): the repository's latest release,
 * with <id>-<version>.tgz and SHA256SUMS. If it also has SHA256SUMS.sig
 * (Ed25519 over "lewdev-plugin <id> v<version>\n" + SHA256SUMS), the key in
 * the plugin's manifest is pinned on first install and every update must be
 * signed by it.
 */
import { createHash, createPublicKey, verify } from "node:crypto";

import {
  compareVersions,
  expectedChecksum,
  parseVersion,
  RELEASE_PUBLIC_KEY_PEM,
} from "@lewdev/core";

export const OFFICIAL_REPO = "harlew-dev/lewdev";
export const OFFICIAL_INDEX_URL = `https://github.com/${OFFICIAL_REPO}/releases/download/plugins/index.json`;
const OFFICIAL_DOWNLOAD_PREFIX = `https://github.com/${OFFICIAL_REPO}/releases/download/plugins/`;
const USER_AGENT = "lewdev-plugins";
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
export const MAX_PLUGIN_ARCHIVE_BYTES = 50 * 1024 * 1024;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class RegistryError extends Error {
  override name = "RegistryError";
}

export interface IndexEntry {
  id: string;
  name: string;
  description: string;
  version: string;
  /** Archive file name in the plugins release. */
  file: string;
  sha256: string;
  apiVersion: number;
  engines?: { lewdev?: string };
  requires?: Record<string, string>;
}

export interface PluginIndex {
  generatedAt: string;
  plugins: IndexEntry[];
}

export interface ResolvedRelease {
  id: string;
  version: string;
  url: string;
  sha256: string;
  /** Third-party: whether SHA256SUMS was signed, and the key it verified with. */
  signed: boolean;
  publicKey?: string;
  /**
   * A signed third-party release installed for the first time: the
   * signature and checksums (base64), checked after download against the
   * key in the archive's manifest, which is then pinned.
   */
  deferred?: { signature: string; checksums: string };
}

export interface RegistryOptions {
  fetch?: FetchLike;
  /** Overrides for tests and self-hosting. */
  indexUrl?: string;
  indexPublicKeyPem?: string | null;
  githubApi?: string;
  githubToken?: string;
}

export function indexMessage(body: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from("lewdev-plugins index\n", "utf8"), Buffer.from(body)]);
}

export function pluginReleaseMessage(id: string, version: string, checksums: Uint8Array): Buffer {
  return Buffer.concat([
    Buffer.from(`lewdev-plugin ${id} v${version}\n`, "utf8"),
    Buffer.from(checksums),
  ]);
}

function ed25519Key(material: string) {
  const key = material.includes("BEGIN")
    ? createPublicKey(material)
    : createPublicKey({ key: Buffer.from(material, "base64"), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ed25519")
    throw new RegistryError("The signing key isn't Ed25519.");
  return key;
}

export function verifySignature(
  message: Buffer,
  signature: Uint8Array,
  keyMaterial: string,
): boolean {
  if (signature.length !== 64) return false;
  return verify(null, message, ed25519Key(keyMaterial), Buffer.from(signature));
}

export function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export async function readLimited(
  response: Response,
  max: number,
  what: string,
): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > max)
    throw new RegistryError(`The ${what} is too large.`);
  if (!response.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new RegistryError(`The ${what} is too large.`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const ID = /^[a-z][a-z0-9-]{1,39}$/;

function validIndex(raw: unknown): PluginIndex {
  const index = raw as Partial<PluginIndex> | null;
  if (!index || typeof index.generatedAt !== "string" || !Array.isArray(index.plugins)) {
    throw new RegistryError("The plugin index is malformed.");
  }
  for (const entry of index.plugins) {
    if (
      !entry ||
      typeof entry.id !== "string" ||
      !ID.test(entry.id) ||
      typeof entry.version !== "string" ||
      !parseVersion(entry.version) ||
      typeof entry.file !== "string" ||
      !/^[a-z0-9.-]+\.tgz$/.test(entry.file) ||
      typeof entry.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(entry.sha256)
    ) {
      throw new RegistryError("The plugin index has a malformed entry.");
    }
  }
  return index as PluginIndex;
}

export class Registry {
  readonly #fetch: FetchLike;
  readonly #indexUrl: string;
  readonly #indexKey: string | null;
  readonly #githubApi: string;
  readonly #githubToken: string | undefined;
  #index: Promise<PluginIndex> | null = null;

  constructor(options: RegistryOptions = {}) {
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#indexUrl = options.indexUrl ?? OFFICIAL_INDEX_URL;
    this.#indexKey =
      options.indexPublicKeyPem === undefined ? RELEASE_PUBLIC_KEY_PEM : options.indexPublicKeyPem;
    this.#githubApi = (options.githubApi ?? "https://api.github.com").replace(/\/+$/, "");
    this.#githubToken = options.githubToken;
  }

  async #get(
    url: string,
    max: number,
    what: string,
    headers: Record<string, string> = {},
  ): Promise<Uint8Array> {
    let response: Response;
    try {
      response = await this.#fetch(url, {
        headers: { "User-Agent": USER_AGENT, ...headers },
        redirect: "follow",
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new RegistryError(
        `Couldn't download the ${what}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (response.status === 404) throw new RegistryError(`The ${what} wasn't found.`);
    if (!response.ok)
      throw new RegistryError(`GitHub answered ${response.status} for the ${what}.`);
    return readLimited(response, max, what);
  }

  /** The verified official index, fetched once per Registry. */
  index(lastSeen?: string): Promise<PluginIndex> {
    this.#index ??= (async () => {
      if (!this.#indexKey) {
        throw new RegistryError(
          "This build has no signing key, so it can't verify official plugins.",
        );
      }
      // The index first: a missing index means nothing is published yet, which
      // reads better than the missing signature that would otherwise win the race.
      let body: Uint8Array;
      try {
        body = await this.#get(this.#indexUrl, MAX_METADATA_BYTES, "plugin index");
      } catch (error) {
        if (error instanceof RegistryError && error.message.endsWith("wasn't found.")) {
          throw new RegistryError("No official plugins have been published yet.");
        }
        throw error;
      }
      const signature = await this.#get(`${this.#indexUrl}.sig`, 1024, "plugin index signature");
      if (!verifySignature(indexMessage(body), signature, this.#indexKey)) {
        throw new RegistryError("The plugin index signature doesn't verify; refusing it.");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder().decode(body));
      } catch {
        throw new RegistryError("The plugin index isn't JSON.");
      }
      const index = validIndex(parsed);
      if (lastSeen && Date.parse(index.generatedAt) < Date.parse(lastSeen)) {
        throw new RegistryError(
          "The plugin index is older than one already seen; refusing a rollback.",
        );
      }
      return index;
    })();
    this.#index.catch(() => {
      this.#index = null;
    });
    return this.#index;
  }

  async official(id: string): Promise<ResolvedRelease & { entry: IndexEntry }> {
    const index = await this.index();
    const matches = index.plugins.filter((entry) => entry.id === id);
    const entry = matches.sort((a, b) => compareVersions(b.version, a.version))[0];
    if (!entry) throw new RegistryError(`There's no official plugin called ${id}.`);
    const base = this.#indexUrl.slice(0, this.#indexUrl.lastIndexOf("/") + 1);
    return {
      id,
      version: entry.version,
      url: `${base}${entry.file}`,
      sha256: entry.sha256,
      signed: true,
      entry,
    };
  }

  /** The latest release of a third-party repository. */
  async github(repo: string, id: string | null, pinnedKey?: string): Promise<ResolvedRelease> {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new RegistryError(`${repo} isn't an owner/repo name.`);
    }
    const body = await this.#get(
      `${this.#githubApi}/repos/${repo}/releases/latest`,
      MAX_METADATA_BYTES,
      `latest release of ${repo}`,
      {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(this.#githubToken ? { Authorization: `Bearer ${this.#githubToken}` } : {}),
      },
    );
    const release = JSON.parse(new TextDecoder().decode(body)) as {
      tag_name?: string;
      assets?: { name?: string; browser_download_url?: string }[];
    };
    const tag = release.tag_name ?? "";
    const version = parseVersion(tag)?.join(".");
    if (!version)
      throw new RegistryError(
        `${repo}'s latest release tag ${JSON.stringify(tag)} isn't a version.`,
      );
    const prefix = `https://github.com/${repo}/releases/download/${tag}/`;
    const assets = new Map<string, string>();
    for (const asset of release.assets ?? []) {
      if (asset.name && asset.browser_download_url?.startsWith(prefix)) {
        assets.set(asset.name, asset.browser_download_url);
      }
    }
    const archives = [...assets.keys()].filter((name) =>
      id ? name === `${id}-${version}.tgz` : name.endsWith(`-${version}.tgz`),
    );
    if (archives.length !== 1 || !archives[0]) {
      throw new RegistryError(
        `${repo} ${tag} should have exactly one ${id ?? "<id>"}-${version}.tgz; it has ${archives.length}.`,
      );
    }
    const file = archives[0];
    const pluginId = file.slice(0, -`-${version}.tgz`.length);
    const sumsUrl = assets.get("SHA256SUMS");
    if (!sumsUrl) throw new RegistryError(`${repo} ${tag} has no SHA256SUMS.`);
    const sums = await this.#get(sumsUrl, MAX_METADATA_BYTES, "checksums");
    const expected = expectedChecksum(new TextDecoder().decode(sums), file);
    const sigUrl = assets.get("SHA256SUMS.sig");
    let signed = false;
    if (sigUrl) {
      const signature = await this.#get(sigUrl, 1024, "checksum signature");
      if (pinnedKey) {
        if (!verifySignature(pluginReleaseMessage(pluginId, version, sums), signature, pinnedKey)) {
          throw new RegistryError(
            `${repo} ${tag} isn't signed by the key pinned when it was installed.`,
          );
        }
        signed = true;
      } else {
        // Verified after download against the manifest's key, which is then pinned.
        return {
          id: pluginId,
          version,
          url: assets.get(file) ?? "",
          sha256: expected,
          signed: false,
          deferred: {
            signature: Buffer.from(signature).toString("base64"),
            checksums: Buffer.from(sums).toString("base64"),
          },
        };
      }
    } else if (pinnedKey) {
      throw new RegistryError(`${repo} ${tag} is unsigned, but this plugin was installed signed.`);
    }
    return { id: pluginId, version, url: assets.get(file) ?? "", sha256: expected, signed };
  }

  /** Downloads and checks an archive against its expected SHA-256. */
  async download(release: ResolvedRelease): Promise<Uint8Array> {
    const allowed =
      release.url.startsWith(OFFICIAL_DOWNLOAD_PREFIX) ||
      release.url.startsWith("https://github.com/") ||
      release.url.startsWith(this.#indexUrl.slice(0, this.#indexUrl.lastIndexOf("/") + 1));
    if (!allowed) throw new RegistryError(`Refusing to download from ${release.url}.`);
    const data = await this.#get(release.url, MAX_PLUGIN_ARCHIVE_BYTES, `${release.id} archive`);
    if (sha256(data) !== release.sha256) {
      throw new RegistryError(
        `${release.id} ${release.version} doesn't match its checksum; refusing it.`,
      );
    }
    return data;
  }
}
