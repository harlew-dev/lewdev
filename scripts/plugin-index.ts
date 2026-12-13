/**
 * Writes dist/plugins/index.json for the official plugins release: one entry
 * per archive in dist/plugins (from `bun scripts/build-plugins.ts --package`)
 * plus, with --previous <index.json>, every older entry whose archive is
 * still published, so earlier versions stay installable.
 *
 * The CI workflow signs it: Ed25519 over "lewdev-plugins index\n" + the
 * file's bytes, with the lewdev release key, into index.json.sig. Pass
 * --sign <key.pem> to sign locally (only for testing a self-hosted index).
 */
import { createPrivateKey, sign } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  indexMessage,
  type IndexEntry,
  type PluginIndex,
  sha256,
} from "../packages/host/src/registry.js";
import { extractPlugin } from "../packages/host/src/archive.js";
import { readManifest } from "../packages/host/src/manifest.js";

const outDir = resolve(import.meta.dir, "..", "dist", "plugins");
const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};

const entries = new Map<string, IndexEntry>();
const previous = option("--previous");
if (previous) {
  const old = JSON.parse(await readFile(previous, "utf8")) as PluginIndex;
  for (const entry of old.plugins) entries.set(entry.file, entry);
}

for (const file of (await readdir(outDir)).filter((name) => name.endsWith(".tgz")).sort()) {
  const data = new Uint8Array(await readFile(join(outDir, file)));
  const scratch = join(outDir, `.index-${file}`);
  await extractPlugin(data, scratch);
  const manifest = await readManifest(scratch);
  await Bun.$`rm -rf ${scratch}`.quiet();
  if (file !== `${manifest.id}-${manifest.version}.tgz`) {
    throw new Error(`${file} holds ${manifest.id} ${manifest.version}; rename or rebuild it.`);
  }
  const sum = sha256(data);
  const existing = entries.get(file);
  if (existing && existing.sha256 !== sum) {
    throw new Error(
      `${file} is already published with different contents; bump the plugin's version.`,
    );
  }
  entries.set(file, {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description ?? "",
    version: manifest.version,
    file,
    sha256: sum,
    apiVersion: manifest.apiVersion,
    ...(manifest.engines ? { engines: manifest.engines } : {}),
    ...(manifest.requires ? { requires: manifest.requires } : {}),
  });
}

const index: PluginIndex = {
  generatedAt: new Date().toISOString(),
  plugins: [...entries.values()].sort((a, b) => a.file.localeCompare(b.file)),
};
const body = new TextEncoder().encode(`${JSON.stringify(index, null, 2)}\n`);
await writeFile(join(outDir, "index.json"), body);
console.log(`index.json: ${index.plugins.length} archive(s)`);

const keyPath = option("--sign");
if (keyPath) {
  const key = createPrivateKey(await readFile(keyPath, "utf8"));
  await writeFile(join(outDir, "index.json.sig"), sign(null, indexMessage(body), key));
  console.log("index.json.sig written");
}
