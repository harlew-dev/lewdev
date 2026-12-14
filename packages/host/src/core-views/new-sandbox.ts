import {
  type CreateSandboxInput,
  describeError,
  type RuntimeAvailabilityReport,
  type SnapshotInfo,
  savePrivateKey,
} from "@lewdev/core";
import {
  defineView,
  type FormField,
  type FormValues,
  type ViewContribution,
  view,
} from "@lewdev/plugin-api";

import type { PluginHost } from "../host.js";
import {
  formError,
  formValues,
  NOT_CONNECTED,
  requireCore,
  SANDBOXES_CHANGED,
  text,
} from "./common.js";
import {
  createSizeInput,
  IMAGE_PRESETS,
  RUNTIME_CHOICES,
  RUNTIME_LABELS,
  type RuntimeChoice,
  readDockerfileContents,
  SIZE_PRESETS,
  type SizeId,
  STOP_IDLE_CHOICES,
  UNKNOWN_RUNTIME_REPORT,
} from "./create-form.js";
import { formatAge, formatMemory, sandboxLabel } from "./format.js";
import { dockerfileFields, dockerfileValues } from "./snapshots.js";

/** The size choice that keeps a snapshot's own CPU, memory and disk. */
const SNAPSHOT_SIZE = "snapshot";

function runtimeOptions(report: RuntimeAvailabilityReport): { value: string; label: string }[] {
  return RUNTIME_CHOICES.map((choice) => {
    if (choice.runtime === undefined) {
      return { value: choice.id, label: "Default (the server's choice)" };
    }
    // A server that doesn't report a runtime leaves it selectable.
    const status = report[choice.runtime] ?? { state: "unknown" };
    const note =
      status.state === "off"
        ? " (disabled on this server)"
        : status.state === "unhealthy"
          ? ` (${status.detail ?? "unhealthy"})`
          : "";
    return { value: choice.id, label: `${choice.label}${note}` };
  });
}

function presetLabel(preset: (typeof SIZE_PRESETS)[number]): string {
  return `${preset.label}: ${preset.cpu} vCPU · ${formatMemory(preset.memoryMB)} · ${preset.diskGB} GB disk`;
}

/** The New sandbox form; `snapshot` preselects that snapshot as the image. */
export function newSandboxFields(
  snapshots: SnapshotInfo[],
  runtimes: RuntimeAvailabilityReport,
  snapshot?: string,
): FormField[] {
  const fromSnapshot = snapshot !== undefined && snapshots.some((s) => s.name === snapshot);
  const otherImages = [...IMAGE_PRESETS, "custom", "dockerfile"];
  const presetOptions = SIZE_PRESETS.map((preset) => ({
    value: preset.id,
    label: presetLabel(preset),
  }));
  return [
    {
      kind: "select",
      id: "image",
      label: "Image",
      options: [
        ...IMAGE_PRESETS.map((image) => ({ value: image, label: image })),
        ...(snapshots.length > 0 ? [{ value: "snapshot", label: "A snapshot…" }] : []),
        { value: "custom", label: "Another image…" },
        { value: "dockerfile", label: "A Dockerfile…" },
      ],
      value: fromSnapshot ? "snapshot" : IMAGE_PRESETS[0],
    },
    ...(snapshots.length > 0
      ? [
          {
            kind: "select" as const,
            id: "snapshot",
            label: "Snapshot",
            options: snapshots.map((entry) => ({
              value: entry.name,
              label: `${entry.name} (${entry.image}, ${formatAge(entry.createdAt)} old)`,
            })),
            value: fromSnapshot ? snapshot : (snapshots[0]?.name ?? ""),
            when: { image: "snapshot" },
          },
        ]
      : []),
    {
      kind: "text",
      id: "customImage",
      label: "Image reference",
      required: true,
      placeholder: "ghcr.io/org/image:tag",
      when: { image: "custom" },
    },
    ...dockerfileFields({ image: "dockerfile" }),
    {
      kind: "select",
      id: "size",
      label: "Size",
      options: [...presetOptions, { value: "custom", label: "Custom" }],
      value: "default",
      when: { image: otherImages },
    },
    ...(snapshots.length > 0
      ? [
          {
            kind: "select" as const,
            id: "snapshotSize",
            label: "Size",
            options: [
              { value: SNAPSHOT_SIZE, label: "The snapshot's size" },
              ...presetOptions,
              { value: "custom", label: "Custom" },
            ],
            value: SNAPSHOT_SIZE,
            when: { image: "snapshot" },
          },
        ]
      : []),
    ...(
      [
        ["cpu", "CPU", "vCPUs"],
        ["memoryGB", "Memory (GB)", "GB"],
        ["diskGB", "Disk (GB)", "whole GB"],
      ] as const
    ).map(
      ([id, label, placeholder]): FormField => ({
        kind: "text",
        id,
        label,
        placeholder,
        when: [
          { image: otherImages, size: "custom" },
          { image: "snapshot", snapshotSize: "custom" },
        ],
      }),
    ),
    {
      kind: "select",
      id: "runtime",
      label: "Runtime",
      options: runtimeOptions(runtimes),
      value: "default",
      help: "gVisor ignores per-sandbox disk quotas and can't use GPUs. Firecracker's first boot takes 10–60 seconds.",
    },
    {
      kind: "select",
      id: "stopIdle",
      label: "Stop when idle",
      options: STOP_IDLE_CHOICES.map((choice) => ({
        value: choice.id,
        label: choice.ms === undefined ? "Never" : `After ${choice.label}`,
      })),
      value: "off",
    },
    { kind: "text", id: "name", label: "Name", placeholder: "optional, unique" },
  ];
}

/** Turns the form's values into a create request; throws a message to show. */
export async function newSandboxInput(
  values: FormValues,
  snapshots: () => Promise<SnapshotInfo[]>,
): Promise<CreateSandboxInput> {
  const input: CreateSandboxInput = {};
  const name = text(values, "name");
  if (name) input.name = name;

  const image = text(values, "image");
  let snapshot: SnapshotInfo | undefined;
  switch (image) {
    case "dockerfile":
      input.dockerfile = await readDockerfileContents(dockerfileValues(values));
      break;
    case "custom": {
      const reference = text(values, "customImage");
      if (!reference) throw new Error("Image is required.");
      input.image = reference;
      break;
    }
    case "snapshot": {
      const chosen = text(values, "snapshot");
      if (!chosen) throw new Error("Choose a snapshot.");
      input.image = chosen;
      snapshot = (await snapshots()).find((entry) => entry.name === chosen);
      break;
    }
    default:
      input.image = image || IMAGE_PRESETS[0];
  }

  const size = text(values, image === "snapshot" ? "snapshotSize" : "size");
  if (size === SNAPSHOT_SIZE) {
    if (snapshot?.cpu !== undefined) input.cpu = snapshot.cpu;
    if (snapshot?.memoryMB !== undefined) input.memoryMB = snapshot.memoryMB;
    if (snapshot?.diskGB !== undefined) input.diskGB = snapshot.diskGB;
  } else {
    const isPreset = SIZE_PRESETS.some((preset) => preset.id === size);
    Object.assign(
      input,
      createSizeInput({
        size: (isPreset || size === "custom" ? size : "default") as SizeId,
        customCpu: text(values, "cpu"),
        customMemoryGB: text(values, "memoryGB"),
        customDiskGB: text(values, "diskGB"),
      }),
    );
  }

  const stopIdle = STOP_IDLE_CHOICES.find((choice) => choice.id === text(values, "stopIdle"));
  if (stopIdle?.ms !== undefined) input.lifecycle = { stopIfIdleForMS: stopIdle.ms };

  const runtime = text(values, "runtime") as RuntimeChoice;
  if (runtime && runtime !== "default" && runtime in RUNTIME_LABELS) {
    input.runtime = runtime;
  }
  return input;
}

export function newSandboxViews(host: PluginHost): ViewContribution<never>[] {
  return [
    defineView<{ error: string | null }>({
      id: "new-sandbox",
      title: "New sandbox",
      placement: "page",
      initialState: { error: null },
      render: async (_ctx, state, params) => {
        const core = host.core;
        if (!core) return NOT_CONNECTED;
        const [snapshots, runtimes] = await Promise.all([
          core.listSnapshots().catch(() => [] as SnapshotInfo[]),
          core.getRuntimeAvailability().catch(() => UNKNOWN_RUNTIME_REPORT),
        ]);
        const snapshot = typeof params.snapshot === "string" ? params.snapshot : undefined;
        return view.form({
          title: "New sandbox",
          fields: newSandboxFields(snapshots, runtimes, snapshot),
          submit: { id: "create", title: "Create sandbox", style: "primary" },
          ...(state.error ? { error: state.error } : {}),
        });
      },
      onAction: {
        create: async (_ctx, _state, args) => {
          let input: CreateSandboxInput;
          try {
            input = await newSandboxInput(formValues(args), () =>
              requireCore(host).listSnapshots(),
            );
          } catch (error) {
            return { state: formError(error) };
          }
          let created: Awaited<ReturnType<ReturnType<typeof requireCore>["createSandbox"]>>;
          try {
            created = await requireCore(host).createSandbox(input);
          } catch (error) {
            return { state: formError(error) };
          }
          void host.runHook("sandbox.created", { sandboxId: created.sandbox.id });
          let warning: string | null = null;
          if (created.privateKey) {
            try {
              await savePrivateKey(created.sandbox.id, created.privateKey, host.env);
            } catch (error) {
              warning = `its SSH key could not be saved: ${describeError(error)}`;
            }
          } else {
            warning = "the server returned no SSH private key";
          }
          host.events.emit(SANDBOXES_CHANGED);
          const label = sandboxLabel(created.sandbox);
          return {
            state: { error: null },
            toast: warning
              ? { message: `Created ${label}, but ${warning}.`, tone: "warn" }
              : { message: `Created ${label}.`, tone: "ok" },
            openSandbox: created.sandbox.id,
          };
        },
      },
    }),
  ];
}
