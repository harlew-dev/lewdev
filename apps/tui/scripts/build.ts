import { resolve } from "node:path";

type Libc = "glibc" | "musl";

interface ProcessReport {
  getReport?: () => { header?: { glibcVersionRuntime?: string } };
}

/**
 * OpenTUI selects its Linux native package at runtime from OPENTUI_LIBC. Bun
 * resolves every dynamic import for the target platform at build time, so a
 * glibc build would also require the musl package unless the value is inlined.
 * Default to the host libc and let OPENTUI_LIBC choose explicitly.
 */
function linuxLibc(): Libc {
  const selected = process.env.OPENTUI_LIBC?.trim();
  if (selected === "glibc" || selected === "musl") {
    return selected;
  }
  if (selected) {
    throw new Error(`OPENTUI_LIBC must be "glibc" or "musl", got ${JSON.stringify(selected)}`);
  }

  const report = (process as unknown as { report?: ProcessReport }).report;
  return report?.getReport?.().header?.glibcVersionRuntime ? "glibc" : "musl";
}

const entry = resolve(import.meta.dir, "../src/index.tsx");
const outfile = resolve(import.meta.dir, "../../../dist/lewdev");

/**
 * `lewdev serve` imports "lewdev-web-assets"; from source that import fails
 * and the web UI is bundled on the fly. Here it resolves to the bundled web
 * UI, so the binary carries it.
 */
const { buildWeb } = await import("../../web/build.ts");
const web = await buildWeb();
const webAssets: Bun.BunPlugin = {
  name: "lewdev-web-assets",
  setup(build) {
    build.onResolve({ filter: /^lewdev-web-assets$/ }, () => ({
      path: "lewdev-web-assets",
      namespace: "lewdev-web",
    }));
    build.onLoad({ filter: /.*/, namespace: "lewdev-web" }, () => ({
      contents: `export default ${JSON.stringify(web)};`,
      loader: "js",
    }));
  },
};

const define: Record<string, string> = {};
if (process.platform === "linux") {
  define["process.env.OPENTUI_LIBC"] = JSON.stringify(linuxLibc());
}

// `--target bun-linux-x64` etc. cross-compiles, as `bun build --compile` does.
const targetIndex = process.argv.indexOf("--target");
const target = targetIndex === -1 ? undefined : process.argv[targetIndex + 1];

const result = await Bun.build({
  entrypoints: [entry],
  compile: target ? { outfile, target: target as Bun.Build.CompileTarget } : { outfile },
  define,
  plugins: [webAssets],
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
console.log(
  `built ${outfile}${process.platform === "win32" ? ".exe" : ""} (web UI ${(web.js.length / 1024).toFixed(0)} KiB)`,
);
