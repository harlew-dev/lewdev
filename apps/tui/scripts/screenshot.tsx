#!/usr/bin/env bun
/**
 * Renders the real sandbox list with sample data and writes a self-contained
 * HTML page framed for the README hero image.
 *
 * Usage: bun apps/tui/scripts/screenshot.tsx [out.html]
 *
 * The app is pointed at a throwaway config directory and a fake API client, so
 * the script never reads the real config or touches the network.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type {
  AccountInfo,
  ApiTokenInfo,
  RuntimeAvailabilityReport,
  SandboxInfo,
  SnapshotInfo,
} from "@lewdev/core";
import { LewdevApi } from "@lewdev/core";
import type { CapturedFrame, CapturedSpan } from "@opentui/core";
import { TextAttributes } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot } from "@opentui/react";
import { act } from "react";

import { App } from "../src/app";
import { colors } from "../src/theme";

const COLUMNS = 120;
const ROWS = 26;

/** The page is captured at 2x, so 1200x630 CSS px becomes 2400x1260. */
const PAGE_WIDTH = 1200;
const PAGE_HEIGHT = 630;
const WINDOW_LEFT = 72;
const WINDOW_TOP = 76;

const FONT_SIZE = 16;
/** DejaVu Sans Mono's advance at 16px, so the glyphs and cells line up. */
const CELL_WIDTH = 9.633;
/** About 1.25x the font size, like a typical terminal line height. */
const CELL_HEIGHT = 20;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function ago(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

const SANDBOXES: SandboxInfo[] = [
  {
    id: "sbx_7f3c2a91b8d4",
    name: "web",
    image: "nginx:1.27-alpine",
    status: "started",
    cpu: 2,
    memoryMB: 2048,
    diskGB: 20,
    createdAt: ago(4 * MINUTE),
    publicURL: "https://web.demo.invalid",
    exposedPorts: [{ port: 8080, url: "https://web.demo.invalid" }],
    runtime: "docker",
  },
  {
    id: "sbx_2d9e4c71a6f0",
    name: "api",
    image: "oven/bun:1.2-alpine",
    status: "started",
    cpu: 4,
    memoryMB: 4096,
    diskGB: 40,
    createdAt: ago(52 * MINUTE),
    publicURL: "https://api.demo.invalid",
    exposedPorts: [{ port: 3000, url: "https://api.demo.invalid" }],
    runtime: "gvisor",
  },
  {
    id: "sbx_9a1f6b30c5e2",
    name: "worker",
    image: "node:22-slim",
    status: "started",
    cpu: 2,
    memoryMB: 4096,
    diskGB: 30,
    createdAt: ago(5 * HOUR),
    publicURL: "",
    exposedPorts: [],
    runtime: "firecracker",
  },
  {
    id: "sbx_4b8d2e59f1a7",
    name: "postgres",
    image: "postgres:16-alpine",
    status: "stopped",
    cpu: 2,
    memoryMB: 4096,
    diskGB: 50,
    createdAt: ago(2 * DAY),
    publicURL: "",
    exposedPorts: [],
    runtime: "gvisor",
  },
  {
    id: "sbx_6c0a3f84d7b1",
    name: "ml-train",
    image: "pytorch/pytorch:2.5-cuda12.4-cudnn9-runtime",
    status: "stopped",
    cpu: 8,
    memoryMB: 16_384,
    diskGB: 100,
    createdAt: ago(9 * DAY),
    publicURL: "",
    exposedPorts: [],
    runtime: "kata",
  },
  {
    id: "sbx_1e5b7a29c4d8",
    name: "docs-preview",
    image: "nginx:1.27-alpine",
    status: "started",
    cpu: 1,
    memoryMB: 1024,
    diskGB: 10,
    createdAt: ago(23 * DAY),
    publicURL: "https://docs.demo.invalid",
    exposedPorts: [{ port: 8080, url: "https://docs.demo.invalid" }],
    runtime: "docker",
  },
];

const SNAPSHOTS: SnapshotInfo[] = [
  {
    name: "web-clean",
    image: "nginx:1.27-alpine",
    sourceSandboxID: "sbx_7f3c2a91b8d4",
    createdAt: ago(2 * HOUR),
    cpu: 2,
    memoryMB: 2048,
    diskGB: 20,
  },
  {
    name: "api-baseline",
    image: "oven/bun:1.2-alpine",
    sourceSandboxID: "sbx_2d9e4c71a6f0",
    createdAt: ago(1 * DAY),
    cpu: 4,
    memoryMB: 4096,
    diskGB: 40,
  },
  {
    name: "ml-cuda-ready",
    image: "pytorch/pytorch:2.5-cuda12.4-cudnn9-runtime",
    sourceSandboxID: "sbx_6c0a3f84d7b1",
    createdAt: ago(8 * DAY),
    cpu: 8,
    memoryMB: 16_384,
    diskGB: 100,
  },
];

const ACCOUNT: AccountInfo = {
  role: "admin",
  principalKind: "token",
  principalName: "demo",
};

const RUNTIME_REPORT: RuntimeAvailabilityReport = {
  docker: { state: "available" },
  gvisor: { state: "available" },
  firecracker: { state: "available" },
};

const API_TOKENS: ApiTokenInfo[] = [];

let configRoot = "";

async function writeSampleConfig(): Promise<void> {
  configRoot = await mkdtemp(join(tmpdir(), "lewdev-screenshot-"));
  const configDir = join(configRoot, "lewdev");
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const config = {
    version: 2,
    activeProfile: "demo",
    profiles: {
      demo: {
        apiUrl: "https://aerolvm.demo",
        apiToken: "sample-token-not-a-secret",
      },
    },
  };
  await writeFile(join(configDir, "config.json"), `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
  });
}

/** Sample data for every call the list screen makes; no network, no real host. */
const fakeApi = {
  listSandboxes: async (): Promise<SandboxInfo[]> => SANDBOXES,
  listSnapshots: async (): Promise<SnapshotInfo[]> => SNAPSHOTS,
  whoami: async (): Promise<AccountInfo> => ACCOUNT,
  listApiTokens: async (): Promise<ApiTokenInfo[]> => API_TOKENS,
  getRuntimeAvailability: async (): Promise<RuntimeAvailabilityReport> => RUNTIME_REPORT,
};

function hex(value: number): string {
  return value.toString(16).padStart(2, "0");
}

function cssColor(r: number, g: number, b: number, a: number): string {
  if (a < 255) {
    return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
  }
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

function cellMarkup(span: CapturedSpan): string {
  const inverse = (span.attributes & TextAttributes.INVERSE) !== 0;
  const fgInts = span.fg.toInts();
  const bgInts = span.bg.toInts();
  const [fgR, fgG, fgB, fgA] = inverse ? bgInts : fgInts;
  const [bgR, bgG, bgB, bgA] = inverse ? fgInts : bgInts;

  // Dim is a foreground attribute: blend it toward the cell background rather
  // than using opacity, which would fade the background too.
  const dim = (span.attributes & TextAttributes.DIM) !== 0;
  const r = dim ? Math.round(fgR * 0.55 + bgR * 0.45) : fgR;
  const g = dim ? Math.round(fgG * 0.55 + bgG * 0.45) : fgG;
  const b = dim ? Math.round(fgB * 0.55 + bgB * 0.45) : fgB;

  const decorations: string[] = [];
  if (span.attributes & TextAttributes.UNDERLINE) {
    decorations.push("underline");
  }
  if (span.attributes & TextAttributes.STRIKETHROUGH) {
    decorations.push("line-through");
  }

  let style = `width:${(span.width * CELL_WIDTH).toFixed(3)}px;background:${cssColor(bgR, bgG, bgB, bgA)};color:${cssColor(r, g, b, fgA)};`;
  if (span.attributes & TextAttributes.BOLD) {
    style += "font-weight:700;";
  }
  if (span.attributes & TextAttributes.ITALIC) {
    style += "font-style:italic;";
  }
  if (decorations.length > 0) {
    style += `text-decoration:${decorations.join(" ")};`;
  }
  if (span.attributes & TextAttributes.HIDDEN) {
    style += "color:transparent;";
  }

  return `<span class="c" style="${style}">${escapeHtml(span.text)}</span>`;
}

function renderHtml(frame: CapturedFrame): string {
  const rows = frame.lines
    .map((line) => `<div class="row">${line.spans.map(cellMarkup).join("")}</div>`)
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${PAGE_WIDTH}, initial-scale=1">
<title>lewdev</title>
<style>
  :root {
    color-scheme: dark;
    --page-background: #2a2a2a;
    --terminal-background: ${colors.background};
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: ${PAGE_WIDTH}px;
    height: ${PAGE_HEIGHT}px;
    background: var(--page-background);
    overflow: hidden;
  }
  body { position: relative; }
  .window {
    position: absolute;
    left: ${WINDOW_LEFT}px;
    top: ${WINDOW_TOP}px;
    width: ${PAGE_WIDTH - WINDOW_LEFT}px;
    height: ${PAGE_HEIGHT - WINDOW_TOP}px;
    background: var(--terminal-background);
    border-radius: 12px 0 0 0;
    overflow: hidden;
    box-shadow:
      0 0 0 1px rgba(255, 255, 255, 0.07),
      0 24px 70px rgba(0, 0, 0, 0.45);
  }
  .grid {
    position: absolute;
    inset: 0;
    font-family: "DejaVu Sans Mono", "Liberation Mono", "Noto Sans Mono", Menlo, Consolas, monospace;
    font-size: ${FONT_SIZE}px;
    font-weight: 400;
    line-height: ${CELL_HEIGHT}px;
    font-variant-ligatures: none;
    font-kerning: none;
    white-space: pre;
  }
  .row { height: ${CELL_HEIGHT}px; }
  .c {
    display: inline-block;
    height: ${CELL_HEIGHT}px;
    line-height: ${CELL_HEIGHT}px;
    vertical-align: top;
    text-align: center;
    overflow: visible;
  }
</style>
</head>
<body>
<main class="window" role="img" aria-label="lewdev sandbox list">
<div class="grid">
${rows}
</div>
</main>
</body>
</html>
`;
}

async function main(): Promise<void> {
  const outputPath = resolve(
    process.argv[2] ?? join(import.meta.dir, "../../../dist/screenshot.html"),
  );

  let setup: Awaited<ReturnType<typeof createTestRenderer>> | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  try {
    await writeSampleConfig();
    process.env.XDG_CONFIG_HOME = configRoot;
    process.env.LEWDEV_NO_UPDATE_CHECK = "1";
    delete process.env.SB_API_URL;
    delete process.env.SB_API_TOKEN;
    delete process.env.LEWDEV_PROFILE;

    LewdevApi.fromConfig = () => fakeApi as unknown as LewdevApi;

    setup = await createTestRenderer({
      width: COLUMNS,
      height: ROWS,
      backgroundColor: colors.background,
    });
    root = createRoot(setup.renderer);
    // React 19 defers the initial mount unless the render is wrapped in act in
    // a test environment, which is what OpenTUI's own test helper does. Leave
    // act mode afterwards so the boot effect's async updates render normally.
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    act(() => {
      root?.render(<App />);
    });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

    // Wait for the loaded list and the snapshot count, not the loading state.
    await setup.waitForFrame(
      (frame) =>
        frame.includes("6 sandboxes") &&
        frame.includes("docs-preview") &&
        frame.includes("3 snapshots"),
    );
    await setup.flush();

    const html = renderHtml(setup.captureSpans());
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, html);
    console.log(`Wrote ${outputPath}`);
  } finally {
    root?.unmount();
    if (setup) {
      await setup.dispose();
    }
    await rm(configRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
