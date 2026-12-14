import type { SandboxInfo } from "@lewdev/core";

import { parseOptionalPositive } from "./create-form.js";

/** CPU, memory (GB) and disk (whole GB) as typed; empty means the server's default. */
export function newSnapshotSizeInput(values: { cpu: string; memoryGB: string; diskGB: string }): {
  cpu?: number;
  memoryMB?: number;
  diskGB?: number;
} {
  const cpu = parseOptionalPositive(values.cpu, "CPU", false);
  const memoryGB = parseOptionalPositive(values.memoryGB, "Memory", false);
  const diskGB = parseOptionalPositive(values.diskGB, "Disk", true);

  const input: { cpu?: number; memoryMB?: number; diskGB?: number } = {};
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

/**
 * A snapshot of a running sandbox pauses it briefly, so ask first. Unknown
 * statuses ask too; only statuses known not to be running skip the prompt.
 */
export function createSnapshotNeedsConfirmation(
  status: SandboxInfo["status"] | null | undefined,
): boolean {
  return status !== "stopped" && status !== "destroyed";
}
