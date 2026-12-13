/**
 * Bundles each official plugin in plugins/* into plugins/<id>/dist/plugin.js
 * (with @lewdev/plugin-api inlined) and, with --package, packs it as
 * dist/plugins/<id>-<version>.tgz with a SHA256SUMS file beside them.
 *
 *   bun scripts/build-plugins.ts [--package] [plugin-id…]
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { packPlugin } from "../packages/host/src/archive.js";
import { readManifest } from "../packages/host/src/manifest.js";

const root = resolve(import.meta.dir, "..");
const pluginsRoot = join(root, "plugins");
const outDir = join(root, "dist", "plugins");
const args = process.argv.slice(2);
const pack = args.includes("--package");
const only = new Set(args.filter((arg) => !arg.startsWith("--")));

async function pluginDirs(): Promise<string[]> {
  const entries = await readdir(pluginsRoot, { withFileTypes: true });
  const dirs: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(pluginsRoot, entry.name);
    if (await Bun.file(join(dir, "lewdev-plugin.json")).exists()) dirs.push(dir);
  }
  return dirs.sort();
}

async function buildOne(dir: string): Promise<{ id: string; version: string; archive?: string }> {
  const manifest = await readManifest(dir);
  const result = await Bun.build({
    entrypoints: [join(dir, "src", "index.ts")],
    outdir: join(dir, "dist"),
    naming: "plugin.js",
    target: "bun",
    format: "esm",
    minify: false,
    sourcemap: "none",
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(`${manifest.id}: build failed`);
  }
  console.log(`built ${manifest.id} ${manifest.version}`);
  if (!pack) return { id: manifest.id, version: manifest.version };
  await mkdir(outDir, { recursive: true });
  const archive = join(outDir, `${manifest.id}-${manifest.version}.tgz`);
  await packPlugin(dir, archive);
  return { id: manifest.id, version: manifest.version, archive };
}

const dirs = await pluginDirs();
const built: { id: string; version: string; archive?: string }[] = [];
for (const dir of dirs) {
  const name = dir.slice(pluginsRoot.length + 1);
  if (only.size > 0 && !only.has(name)) continue;
  built.push(await buildOne(dir));
}

if (pack) {
  const lines: string[] = [];
  for (const entry of built) {
    if (!entry.archive) continue;
    const digest = createHash("sha256")
      .update(await readFile(entry.archive))
      .digest("hex");
    lines.push(`${digest}  ${entry.id}-${entry.version}.tgz`);
  }
  await rm(join(outDir, "SHA256SUMS"), { force: true });
  await writeFile(join(outDir, "SHA256SUMS"), `${lines.join("\n")}\n`);
  console.log(`packed ${lines.length} plugin(s) into ${outDir}`);
}
