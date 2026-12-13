/**
 * Plugin archives: a gzipped ustar tarball holding lewdev-plugin.json, dist/
 * and optional README.md, LICENSE and assets/. Extraction accepts only
 * regular files and directories with relative paths inside the target, and
 * caps sizes, so a hostile archive can't write outside it or fill the disk.
 */
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { MANIFEST_FILE } from "./manifest.js";

export const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
export const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;
export const MAX_ENTRIES = 5000;

const PACKED = [MANIFEST_FILE, "dist", "README.md", "LICENSE", "assets"];

export class ArchiveError extends Error {
  override name = "ArchiveError";
}

export interface TarEntry {
  path: string;
  type: "file" | "dir";
  mode: number;
  data: Uint8Array;
}

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

function header(entry: TarEntry): Uint8Array {
  const block = new Uint8Array(512);
  const enc = new TextEncoder();
  let name = entry.path + (entry.type === "dir" ? "/" : "");
  let prefix = "";
  if (enc.encode(name).length > 100) {
    const cut = name.lastIndexOf("/", Math.min(name.length - 2, 155));
    prefix = name.slice(0, cut);
    name = name.slice(cut + 1);
    if (enc.encode(name).length > 100 || enc.encode(prefix).length > 155) {
      throw new ArchiveError(`Path too long for a tar archive: ${entry.path}`);
    }
  }
  const put = (text: string, offset: number) => block.set(enc.encode(text), offset);
  put(name, 0);
  put(octal(entry.mode & 0o7777, 8), 100);
  put(octal(0, 8), 108);
  put(octal(0, 8), 116);
  put(octal(entry.type === "file" ? entry.data.length : 0, 12), 124);
  put(octal(0, 12), 136);
  put("        ", 148);
  put(entry.type === "dir" ? "5" : "0", 156);
  put("ustar\0", 257);
  put("00", 263);
  put(prefix, 345);
  let sum = 0;
  for (const byte of block) sum += byte;
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

export function tar(entries: TarEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    chunks.push(header(entry));
    if (entry.type === "file") {
      chunks.push(entry.data);
      const pad = (512 - (entry.data.length % 512)) % 512;
      if (pad) chunks.push(new Uint8Array(pad));
    }
  }
  chunks.push(new Uint8Array(1024));
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function readString(block: Uint8Array, offset: number, length: number): string {
  const slice = block.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return new TextDecoder().decode(end === -1 ? slice : slice.subarray(0, end));
}

function readOctal(block: Uint8Array, offset: number, length: number): number {
  const text = readString(block, offset, length).trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) throw new ArchiveError("Corrupt tar header.");
  return Number.parseInt(text, 8);
}

/** Normalises an entry path, refusing anything that could leave the target. */
export function safeEntryPath(raw: string): string | null {
  let path = raw.replace(/\\/g, "/");
  while (path.startsWith("./")) path = path.slice(2);
  path = path.replace(/\/+$/, "");
  if (path === "" || path === ".") return null;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) {
    throw new ArchiveError(`Archive entry has an absolute path: ${raw}`);
  }
  const normal = posix.normalize(path);
  if (normal === ".." || normal.startsWith("../") || normal.split("/").includes("..")) {
    throw new ArchiveError(`Archive entry leaves the plugin folder: ${raw}`);
  }
  return normal;
}

export function untar(data: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  let unpacked = 0;
  let longName: string | null = null;
  while (offset + 512 <= data.length) {
    const block = data.subarray(offset, offset + 512);
    if (block.every((byte) => byte === 0)) break;
    const stored = readOctal(block, 148, 8);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : (block[i] ?? 0);
    if (sum !== stored) throw new ArchiveError("Corrupt tar header checksum.");
    const size = readOctal(block, 124, 12);
    const type = String.fromCharCode(block[156] ?? 0);
    const prefix = readString(block, 345, 155);
    const name =
      longName ?? (prefix ? `${prefix}/${readString(block, 0, 100)}` : readString(block, 0, 100));
    longName = null;
    const mode = readOctal(block, 100, 8);
    const body = offset + 512;
    if (body + size > data.length) throw new ArchiveError("Truncated archive.");
    const content = data.subarray(body, body + size);
    offset = body + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = readString(content, 0, content.length);
      continue;
    }
    if (type === "x" || type === "g") continue; // pax metadata: ignored
    const path = safeEntryPath(name);
    if (path === null) continue;
    if (type === "5") {
      entries.push({ path, type: "dir", mode, data: new Uint8Array() });
    } else if (type === "0" || type === "\0") {
      unpacked += size;
      if (unpacked > MAX_UNPACKED_BYTES) throw new ArchiveError("Archive unpacks too large.");
      entries.push({ path, type: "file", mode, data: content.slice() });
    } else {
      throw new ArchiveError(`Archive entry ${name} is not a regular file or folder.`);
    }
    if (entries.length > MAX_ENTRIES) throw new ArchiveError("Archive has too many entries.");
  }
  return entries;
}

async function collect(base: string, rel: string, out: TarEntry[]): Promise<void> {
  const full = join(base, rel);
  const info = await lstat(full).catch(() => null);
  if (!info) return;
  const path = rel.split(sep).join("/");
  if (info.isSymbolicLink()) throw new ArchiveError(`Refusing to pack a symlink: ${path}`);
  if (info.isDirectory()) {
    out.push({ path, type: "dir", mode: 0o755, data: new Uint8Array() });
    for (const name of (await readdir(full)).sort()) await collect(base, join(rel, name), out);
  } else if (info.isFile()) {
    out.push({
      path,
      type: "file",
      mode: info.mode & 0o111 ? 0o755 : 0o644,
      data: await readFile(full),
    });
  }
}

/** Packs a built plugin folder into a .tgz. */
export async function packPlugin(dir: string, outfile: string): Promise<void> {
  const entries: TarEntry[] = [];
  for (const name of PACKED) await collect(dir, name, entries);
  if (!entries.some((entry) => entry.path === MANIFEST_FILE)) {
    throw new ArchiveError(`${dir} has no ${MANIFEST_FILE}.`);
  }
  await writeFile(outfile, gzipSync(tar(entries), { level: 9 }));
}

/** Unpacks a plugin .tgz into `target`, which must be empty or missing. */
export async function extractPlugin(archive: Uint8Array, target: string): Promise<void> {
  if (archive.length > MAX_ARCHIVE_BYTES) throw new ArchiveError("Archive is too large.");
  let raw: Uint8Array;
  try {
    raw = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES + 1024 * 1024 });
  } catch {
    throw new ArchiveError("Archive isn't a valid .tgz.");
  }
  const entries = untar(raw);
  if (!entries.some((entry) => entry.type === "file" && entry.path === MANIFEST_FILE)) {
    throw new ArchiveError(`Archive has no ${MANIFEST_FILE} at its top level.`);
  }
  const root = resolve(target);
  await mkdir(root, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    const dest = resolve(root, entry.path);
    const rel = relative(root, dest);
    if (rel.startsWith("..") || resolve(root, rel) !== dest) {
      throw new ArchiveError(`Archive entry leaves the plugin folder: ${entry.path}`);
    }
    if (entry.type === "dir") {
      await mkdir(dest, { recursive: true, mode: 0o700 });
    } else {
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
      await writeFile(dest, entry.data, { mode: entry.mode & 0o111 ? 0o700 : 0o600 });
    }
  }
}
