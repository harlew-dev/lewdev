/**
 * Bundles the web UI into one script and one stylesheet. Used by `lewdev
 * serve` when running from source, and by the release build, which writes
 * them to dist/web and embeds them in the binary.
 */
import { resolve } from "node:path";
import type { BunPlugin, PluginBuilder } from "bun";
import tailwind from "bun-plugin-tailwind";

/**
 * Unwraps Tailwind's `@supports (color: color-mix(...))` blocks. Tailwind
 * writes each `color-mix()` theme token (lewui's dark-mode tints) as a solid
 * fallback followed by a nested `@supports` override, and Bun's CSS bundler
 * keeps only the first of those overrides, so every other tint would render
 * as a solid colour. Each override follows its fallback, so keeping just its
 * declarations gives the same cascade in every browser with `color-mix()`.
 */
export function unwrapColorMixSupports(css: string): string {
  const header = /@supports\s*\(color:\s*color-mix\(in lab,\s*red,\s*red\)\)\s*\{/g;
  let out = "";
  let at = 0;
  for (let match = header.exec(css); match; match = header.exec(css)) {
    const open = match.index + match[0].length;
    const close = matchingBrace(css, open);
    if (close < 0) break;
    const inner = css.slice(open, close);
    // Nested in a rule, the override is `& { … }`: keep its declarations, as
    // Bun also drops all but the first of several `& { … }` in one rule.
    out += css.slice(at, match.index) + (/^\s*&\s*\{([^{}]*)\}\s*$/.exec(inner)?.[1] ?? inner);
    at = close + 1;
    header.lastIndex = at;
  }
  return out + css.slice(at);
}

/** The index of the `}` that closes the block whose body starts at `from`. */
function matchingBrace(css: string, from: number): number {
  let depth = 1;
  for (let index = from; index < css.length; index += 1) {
    const char = css[index];
    if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) return index;
  }
  return -1;
}

/** bun-plugin-tailwind, with its CSS passed through `unwrapColorMixSupports`. */
const tailwindPlugin: BunPlugin = {
  name: "tailwind",
  setup(build) {
    const wrapped = new Proxy(build, {
      get(target, key) {
        if (key === "onLoad") {
          return ((options, callback) =>
            target.onLoad(options, async (args) => {
              const result = await callback(args);
              if (result && "contents" in result && typeof result.contents === "string") {
                return { ...result, contents: unwrapColorMixSupports(result.contents) };
              }
              return result;
            })) satisfies PluginBuilder["onLoad"];
        }
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return tailwind.setup(wrapped);
  },
};

export interface WebBundle {
  js: string;
  css: string;
}

export async function buildWeb(options: { minify?: boolean } = {}): Promise<WebBundle> {
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "src/main.tsx")],
    target: "browser",
    format: "esm",
    minify: options.minify ?? true,
    sourcemap: "none",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [tailwindPlugin],
  });
  if (!result.success) {
    throw new Error(`Web build failed:\n${result.logs.map(String).join("\n")}`);
  }
  let js = "";
  let css = "";
  for (const output of result.outputs) {
    if (output.path.endsWith(".js")) js += await output.text();
    else if (output.path.endsWith(".css")) css += await output.text();
  }
  if (!js) throw new Error("Web build produced no script.");
  return { js, css };
}

if (import.meta.main) {
  const outDir = resolve(import.meta.dir, "../../dist/web");
  const bundle = await buildWeb();
  await Bun.write(resolve(outDir, "lewdev-web.js"), bundle.js);
  await Bun.write(resolve(outDir, "lewdev-web.css"), bundle.css);
  console.log(
    `web: ${(bundle.js.length / 1024).toFixed(0)} KiB js, ${(bundle.css.length / 1024).toFixed(0)} KiB css → ${outDir}`,
  );
}
