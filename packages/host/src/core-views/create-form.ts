import { type ContainerRuntime, describeError, type RuntimeAvailabilityReport } from "@lewdev/core";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/** Shared pieces of the New sandbox, New snapshot and Resize forms. */

export type DockerfileMode = "file" | "paste";

export type SizeId = "small" | "default" | "large" | "xlarge" | "custom";

export type RuntimeChoice = "default" | ContainerRuntime;

export interface SizeFormValues {
  size: SizeId;
  customCpu: string;
  customMemoryGB: string;
  customDiskGB: string;
}

const MINUTE_MS = 60 * 1000;

export const STOP_IDLE_CHOICES: Array<{ id: string; label: string; ms?: number }> = [
  { id: "off", label: "Off" },
  { id: "15m", label: "15m", ms: 15 * MINUTE_MS },
  { id: "30m", label: "30m", ms: 30 * MINUTE_MS },
  { id: "1h", label: "1h", ms: 60 * MINUTE_MS },
  { id: "2h", label: "2h", ms: 120 * MINUTE_MS },
  { id: "4h", label: "4h", ms: 240 * MINUTE_MS },
];

export const RUNTIME_CHOICES: Array<{
  id: RuntimeChoice;
  label: string;
  runtime?: ContainerRuntime;
}> = [
  { id: "default", label: "Default" },
  { id: "docker", label: "Docker", runtime: "docker" },
  { id: "gvisor", label: "gVisor", runtime: "gvisor" },
  { id: "firecracker", label: "Firecracker", runtime: "firecracker" },
];

export const RUNTIME_LABELS: Record<ContainerRuntime, string> = {
  docker: "Docker",
  gvisor: "gVisor",
  firecracker: "Firecracker",
};

/** Shown until the health request answers; also the fallback when it fails. */
export const UNKNOWN_RUNTIME_REPORT: RuntimeAvailabilityReport = {
  docker: { state: "unknown" },
  gvisor: { state: "unknown" },
  firecracker: { state: "unknown" },
};

export interface SizePreset {
  id: Exclude<SizeId, "custom">;
  label: string;
  cpu: number;
  memoryMB: number;
  diskGB: number;
}

export const SIZE_PRESETS: SizePreset[] = [
  { id: "small", label: "small", cpu: 2, memoryMB: 4096, diskGB: 20 },
  { id: "default", label: "default", cpu: 4, memoryMB: 8192, diskGB: 40 },
  { id: "large", label: "large", cpu: 8, memoryMB: 16384, diskGB: 80 },
  { id: "xlarge", label: "xlarge", cpu: 16, memoryMB: 32768, diskGB: 160 },
];

export const SIZE_CHOICES: Array<{ id: SizeId; label: string }> = [
  ...SIZE_PRESETS.map((preset) => ({ id: preset.id, label: preset.label })),
  { id: "custom", label: "custom" },
];

export const IMAGE_PRESETS = [
  "ubuntu:24.04",
  "ubuntu:22.04",
  "debian:12",
  "alpine:3.22",
  "node:22",
  "python:3.13",
  "golang:1.25",
] as const;

export function sizePreset(id: SizeId): SizePreset | undefined {
  return SIZE_PRESETS.find((preset) => preset.id === id);
}

/** Moves through the size cards, wrapping at the ends. */
export function moveSize(id: SizeId, delta: number): SizeId {
  const index = SIZE_CHOICES.findIndex((choice) => choice.id === id);
  const current = Math.max(index, 0);
  const next = (current + delta + SIZE_CHOICES.length) % SIZE_CHOICES.length;
  return SIZE_CHOICES[next]?.id ?? "default";
}

export function parseOptionalPositive(
  raw: string,
  label: string,
  integer: boolean,
): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive number.`);
  }
  if (integer && !Number.isInteger(value)) {
    throw new Error(`${label} must be a whole number.`);
  }
  return value;
}

export interface CreateSizeInput {
  cpu?: number;
  memoryMB?: number;
  diskGB?: number;
}

/**
 * Converts the size choice to create options. Custom memory is typed in GB and
 * rounded to whole MB; a result under 1 MB is rejected.
 */
export function createSizeInput(values: SizeFormValues): CreateSizeInput {
  const preset = sizePreset(values.size);
  if (preset) {
    return { cpu: preset.cpu, memoryMB: preset.memoryMB, diskGB: preset.diskGB };
  }

  const cpu = parseOptionalPositive(values.customCpu, "CPU", false);
  const memoryGB = parseOptionalPositive(values.customMemoryGB, "Memory", false);
  const diskGB = parseOptionalPositive(values.customDiskGB, "Disk", true);

  const input: CreateSizeInput = {};
  if (cpu !== undefined) {
    input.cpu = cpu;
  }
  if (memoryGB !== undefined) {
    const memoryMB = Math.round(memoryGB * 1024);
    if (memoryMB < 1) {
      throw new Error("Memory must be at least 1 MB.");
    }
    input.memoryMB = memoryMB;
  }
  if (diskGB !== undefined) {
    input.diskGB = diskGB;
  }
  return input;
}

export function expandHomePath(value: string, home: string = homedir()): string {
  if (value === "~") {
    return home;
  }
  if (value.startsWith("~/")) {
    return join(home, value.slice(2));
  }
  return value;
}

/** Expands `~` and resolves against the working directory. */
export function resolveDockerfilePath(
  value: string,
  cwd: string = process.cwd(),
  home: string = homedir(),
): string {
  const expanded = expandHomePath(value.trim(), home);
  return isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
}

/** Reads a Dockerfile from a pasted text or a path (a folder means its `Dockerfile`). */
export async function readDockerfileContents(values: {
  dockerfileMode: DockerfileMode;
  dockerfileContents: string;
  dockerfilePath: string;
}): Promise<string> {
  if (values.dockerfileMode === "paste") {
    if (!values.dockerfileContents.trim()) {
      throw new Error("Paste or type a Dockerfile.");
    }
    return values.dockerfileContents;
  }

  const path = values.dockerfilePath.trim();
  if (!path) {
    throw new Error("Dockerfile path is required.");
  }
  const initial = resolveDockerfilePath(path);
  let resolved = initial;
  try {
    const info = await stat(initial);
    if (info.isDirectory()) {
      resolved = join(initial, "Dockerfile");
    }
  } catch (error) {
    throw new Error(`Could not read ${initial}: ${describeError(error)}`);
  }

  let contents: string;
  try {
    contents = await readFile(resolved, "utf8");
  } catch (error) {
    throw new Error(`Could not read ${resolved}: ${describeError(error)}`);
  }
  if (!contents.trim()) {
    throw new Error(`The Dockerfile at ${resolved} is empty.`);
  }
  return contents;
}
