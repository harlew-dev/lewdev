import type { SandboxInfo, SnapshotInfo } from "@lewdev/core";
import {
  type ActionContribution,
  defineView,
  type DetailField,
  type FormField,
  type ViewContribution,
  view,
} from "@lewdev/plugin-api";

import type { PluginHost } from "../host.js";
import {
  formError,
  formValues,
  hookRefusal,
  NOT_CONNECTED,
  rawText,
  requireCore,
  SNAPSHOTS_CHANGED,
  text,
} from "./common.js";
import { type DockerfileMode, readDockerfileContents } from "./create-form.js";
import {
  formatAge,
  formatCpu,
  formatDateTime,
  formatDisk,
  formatMemory,
  sandboxLabel,
  snapshotSourceLabel,
} from "./format.js";
import { createSnapshotNeedsConfirmation, newSnapshotSizeInput } from "./snapshot-form.js";

export type SnapshotSort = "newest" | "oldest" | "name";

const SORT_LABELS: Record<SnapshotSort, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  name: "By name",
};

const NEXT_SORT: Record<SnapshotSort, SnapshotSort> = {
  newest: "oldest",
  oldest: "name",
  name: "newest",
};

export function sortSnapshots(snapshots: SnapshotInfo[], sort: SnapshotSort): SnapshotInfo[] {
  const time = (snapshot: SnapshotInfo) => Date.parse(snapshot.createdAt) || 0;
  const sorted = [...snapshots];
  switch (sort) {
    case "newest":
      return sorted.sort((a, b) => time(b) - time(a) || a.name.localeCompare(b.name));
    case "oldest":
      return sorted.sort((a, b) => time(a) - time(b) || a.name.localeCompare(b.name));
    case "name":
      return sorted.sort((a, b) => a.name.localeCompare(b.name));
  }
}

/** Sandboxes for source labels; a failure only costs the names. */
async function sandboxesFor(host: PluginHost): Promise<SandboxInfo[]> {
  try {
    return (await host.core?.listSandboxes()) ?? [];
  } catch {
    return [];
  }
}

const dash = (value: number | undefined, format: (n: number) => string) =>
  value === undefined ? "—" : format(value);

export function snapshotViews(host: PluginHost): ViewContribution<never>[] {
  return [
    defineView<{ sort: SnapshotSort }>({
      id: "snapshots",
      title: "Snapshots",
      placement: "home-tab",
      order: 10,
      initialState: { sort: "newest" },
      watch: [SNAPSHOTS_CHANGED],
      render: async (_ctx, state) => {
        const core = host.core;
        if (!core) return NOT_CONNECTED;
        const [snapshots, sandboxes] = await Promise.all([
          core.listSnapshots(),
          sandboxesFor(host),
        ]);
        return view.list({
          title: `Snapshots (${snapshots.length})`,
          columns: [
            { title: "Name", width: 24 },
            { title: "Source", width: 16 },
            { title: "Image", width: 22 },
            { title: "CPU", width: 9 },
            { title: "Memory", width: 9 },
            { title: "Disk", width: 8 },
            { title: "Created", width: 8 },
          ],
          items: sortSnapshots(snapshots, state.sort).map((snapshot) => ({
            id: snapshot.name,
            title: snapshot.name,
            cells: [
              snapshotSourceLabel(snapshot, sandboxes),
              snapshot.image,
              dash(snapshot.cpu, formatCpu),
              dash(snapshot.memoryMB, formatMemory),
              dash(snapshot.diskGB, formatDisk),
              formatAge(snapshot.createdAt),
            ],
            actions: [{ id: "open", title: "Open", args: { name: snapshot.name } }],
          })),
          empty:
            "No snapshots yet. A snapshot saves a sandbox's disk so new sandboxes can boot from it. Create one from a sandbox page, or with New snapshot.",
          filterPlaceholder: "Filter snapshots",
          actions: [
            { id: "new", title: "New snapshot", shortcut: "n", style: "primary" },
            { id: "sort", title: SORT_LABELS[state.sort], shortcut: "s" },
          ],
        });
      },
      onAction: {
        open: (_ctx, _state, args) => ({
          navigate: { view: "snapshot", params: { name: String(args.name) } },
        }),
        new: () => ({ navigate: { view: "new-snapshot" } }),
        sort: (_ctx, state) => ({ state: { sort: NEXT_SORT[state.sort] } }),
      },
    }),

    defineView<null>({
      id: "snapshot",
      title: (params) => String(params.name ?? "Snapshot"),
      placement: "page",
      render: async (_ctx, _state, params) => {
        const core = host.core;
        if (!core) return NOT_CONNECTED;
        const name = String(params.name);
        const [snapshot, sandboxes] = await Promise.all([
          core.getSnapshot(name),
          sandboxesFor(host),
        ]);
        const fields: DetailField[] = [
          { label: "Name", value: snapshot.name },
          { label: "Image", value: snapshot.image },
          ...(snapshot.imageID ? [{ label: "Image ID", value: snapshot.imageID }] : []),
          { label: "Source", value: snapshotSourceLabel(snapshot, sandboxes) },
          { label: "CPU", value: dash(snapshot.cpu, formatCpu) },
          ...(snapshot.gpu !== undefined ? [{ label: "GPU", value: String(snapshot.gpu) }] : []),
          { label: "Memory", value: dash(snapshot.memoryMB, formatMemory) },
          { label: "Disk", value: dash(snapshot.diskGB, formatDisk) },
          ...(snapshot.regionID ? [{ label: "Region", value: snapshot.regionID }] : []),
          ...(snapshot.entrypoint?.length
            ? [{ label: "Entrypoint", value: snapshot.entrypoint.join(" ") }]
            : []),
          { label: "Created", value: formatDateTime(snapshot.createdAt) },
        ];
        return view.detail({
          title: snapshot.name,
          fields,
          actions: [
            {
              id: "new-sandbox",
              title: "New sandbox from snapshot",
              shortcut: "n",
              style: "primary",
            },
            {
              id: "delete",
              title: "Delete snapshot",
              shortcut: "x",
              style: "destructive",
              confirm: {
                title: `Delete snapshot ${snapshot.name}?`,
                body: "Any sandbox already booted from it keeps running, but the snapshot cannot be used again. This action cannot be undone.",
                confirmLabel: "Delete snapshot",
              },
            },
          ],
        });
      },
      onAction: {
        "new-sandbox": (_ctx, _state, _args, params) => ({
          navigate: { view: "new-sandbox", params: { snapshot: String(params.name) } },
        }),
        delete: async (_ctx, _state, _args, params) => {
          const name = String(params.name);
          await requireCore(host).deleteSnapshot(name);
          host.events.emit(SNAPSHOTS_CHANGED);
          return { toast: { message: `Deleted snapshot ${name}.`, tone: "ok" }, back: true };
        },
      },
    }),

    defineView<{ error: string | null }>({
      id: "new-snapshot",
      title: "New snapshot",
      placement: "page",
      initialState: { error: null },
      render: (_ctx, state) =>
        view.form({
          title: "New snapshot",
          fields: [
            {
              kind: "text",
              id: "name",
              label: "Name",
              required: true,
              placeholder: "required, unique",
            },
            {
              kind: "select",
              id: "source",
              label: "Source",
              options: [
                { value: "image", label: "Image reference" },
                { value: "dockerfile", label: "Dockerfile" },
              ],
              value: "image",
            },
            {
              kind: "text",
              id: "image",
              label: "Image",
              required: true,
              placeholder: "ghcr.io/org/image:tag",
              when: { source: "image" },
            },
            ...dockerfileFields({ source: "dockerfile" }),
            {
              kind: "text",
              id: "cpu",
              label: "CPU",
              placeholder: "vCPUs, optional",
            },
            {
              kind: "text",
              id: "memoryGB",
              label: "Memory (GB)",
              placeholder: "optional",
            },
            {
              kind: "text",
              id: "diskGB",
              label: "Disk (GB)",
              placeholder: "optional, whole GB",
            },
          ],
          submit: { id: "create", title: "Create snapshot", style: "primary" },
          ...(state.error ? { error: state.error } : {}),
        }),
      onAction: {
        create: async (_ctx, _state, args) => {
          const values = formValues(args);
          try {
            const core = requireCore(host);
            const name = text(values, "name");
            if (!name) throw new Error("Snapshot name is required.");
            const size = newSnapshotSizeInput({
              cpu: text(values, "cpu"),
              memoryGB: text(values, "memoryGB"),
              diskGB: text(values, "diskGB"),
            });
            const source = text(values, "source") === "dockerfile" ? "dockerfile" : "image";
            let image: string | undefined;
            let dockerfile: string | undefined;
            if (source === "dockerfile") {
              dockerfile = await readDockerfileContents(dockerfileValues(values));
            } else {
              image = text(values, "image");
              if (!image) throw new Error("Image reference is required.");
            }
            const created = await core.registerSnapshot({
              name,
              ...(image ? { image } : {}),
              ...(dockerfile ? { dockerfile } : {}),
              ...size,
            });
            host.events.emit(SNAPSHOTS_CHANGED);
            return {
              state: { error: null },
              toast: { message: `Snapshot ${created.name} created.`, tone: "ok" },
              back: true,
            };
          } catch (error) {
            return { state: formError(error) };
          }
        },
      },
    }),

    defineView<{ error: string | null }>({
      id: "create-snapshot",
      title: "Create snapshot",
      placement: "page",
      initialState: { error: null },
      render: async (_ctx, state, params) => {
        const core = host.core;
        if (!core) return NOT_CONNECTED;
        const sandboxId = String(params.sandboxId ?? "");
        let label = typeof params.sandboxLabel === "string" ? params.sandboxLabel : sandboxId;
        let status: SandboxInfo["status"] | null = null;
        try {
          const sandbox = await core.getSandbox(sandboxId);
          status = sandbox.status;
          if (typeof params.sandboxLabel !== "string") label = sandboxLabel(sandbox);
        } catch {
          // Unknown status asks first, like a running sandbox.
        }
        return view.form({
          title: `Snapshot ${label}`,
          fields: [
            {
              kind: "text",
              id: "name",
              label: "Name",
              required: true,
              placeholder: "required, unique",
              help: "A running sandbox pauses briefly while its disk is copied. Memory, running processes, exposed ports and create-time env are not saved.",
            },
          ],
          submit: {
            id: "create",
            title: "Create snapshot",
            style: "primary",
            ...(createSnapshotNeedsConfirmation(status)
              ? {
                  confirm: {
                    title: `Snapshot ${label}?`,
                    body: "The sandbox pauses briefly while its disk is copied, then keeps running. Large disks can take a while.",
                    confirmLabel: "Create snapshot",
                  },
                }
              : {}),
          },
          ...(state.error ? { error: state.error } : {}),
        });
      },
      onAction: {
        create: async (_ctx, _state, args, params) => {
          const values = formValues(args);
          const sandboxId = String(params.sandboxId ?? "");
          try {
            const core = requireCore(host);
            const name = text(values, "name");
            if (!name) throw new Error("Snapshot name is required.");
            const refusal = await hookRefusal(host, "snapshot.before", sandboxId);
            if (refusal) return { state: { error: refusal } };
            const created = await core.createSnapshot(sandboxId, name, { allowPause: true });
            host.events.emit(SNAPSHOTS_CHANGED);
            return {
              state: { error: null },
              toast: { message: `Snapshot ${created.name} created.`, tone: "ok" },
              back: true,
            };
          } catch (error) {
            return { state: formError(error) };
          }
        },
      },
    }),
  ];
}

export function snapshotActions(): ActionContribution[] {
  return [
    {
      id: "create-snapshot",
      title: "Create snapshot",
      description: "Save this sandbox's disk so new sandboxes can boot from it.",
      scope: "sandbox",
      run: async () => ({ navigate: { view: "create-snapshot" } }),
    },
  ];
}

/** The Dockerfile inputs, shown while `when` holds. */
export function dockerfileFields(when: Record<string, string>): FormField[] {
  return [
    {
      kind: "select",
      id: "dockerfileMode",
      label: "Dockerfile",
      options: [
        { value: "file", label: "From a file" },
        { value: "paste", label: "Paste text" },
      ],
      value: "file",
      when,
    },
    {
      kind: "text",
      id: "dockerfilePath",
      label: "Dockerfile path",
      required: true,
      placeholder: "./Dockerfile, or a folder with one",
      help: "A path on the machine running lewdev.",
      when: { ...when, dockerfileMode: "file" },
    },
    {
      kind: "multiline",
      id: "dockerfileContents",
      label: "Dockerfile contents",
      required: true,
      placeholder: "FROM ubuntu:24.04",
      when: { ...when, dockerfileMode: "paste" },
    },
  ];
}

export function dockerfileValues(values: Parameters<typeof text>[0]): {
  dockerfileMode: DockerfileMode;
  dockerfilePath: string;
  dockerfileContents: string;
} {
  return {
    dockerfileMode: text(values, "dockerfileMode") === "paste" ? "paste" : "file",
    dockerfilePath: text(values, "dockerfilePath"),
    dockerfileContents: rawText(values, "dockerfileContents"),
  };
}
