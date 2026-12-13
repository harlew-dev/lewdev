// Source: ui.harlew.com
// Component: highlighting
// Version: 0.12.0

// `@harlew-dev/lewui/highlight`: syntax highlighting for CodeBlock and
// CodeTabs, with Shiki (an optional peer dependency). An app that wants it
// installs shiki and calls `enableHighlighting()` once; every other module
// stays free of shiki, so an app without it builds and shows plain code.
//
// Shiki loads on the first highlighted block, with its JavaScript regex
// engine (no WebAssembly), and each grammar loads the first time a block
// uses it. Colours are the theme's --syntax-* tokens, not a Shiki theme:
// the theme below maps TextMate scopes to `var(--syntax-*)`.
import type {
  GrammarState,
  HighlighterCore,
  LanguageRegistration,
  ThemeRegistration,
} from "shiki/core";
import {
  setHighlighter,
  type Highlighter,
  type HighlightLine,
  type HighlightState,
} from "@/lib/lewui/syntax";

/** Loads a Shiki grammar: `() => import("shiki/langs/kotlin.mjs")`. */
export type GrammarLoader = () => Promise<
  { default: LanguageRegistration[] } | LanguageRegistration[]
>;

export type HighlightingOptions = {
  /** More grammars, by the names `highlight` and `language` take. */
  grammars?: Record<string, GrammarLoader>;
};

// The grammars lewui knows, each loaded only when a block uses it.
const builtIn: Record<string, GrammarLoader> = {
  ts: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  js: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  bash: () => import("shiki/langs/shellscript.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
};

const aliases: Record<string, string> = {
  typescript: "ts",
  mts: "ts",
  cts: "ts",
  javascript: "js",
  mjs: "js",
  cjs: "js",
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  zsh: "bash",
  console: "bash",
  py: "python",
  golang: "go",
  yml: "yaml",
  md: "markdown",
  patch: "diff",
};

// Tokens outside every rule get this colour, and render without one.
const plain = "var(--syntax-plain)";

const rule = (scope: string[], token: string) => ({
  scope,
  settings: { foreground: `var(--syntax-${token})` },
});

// TextMate scopes to the --syntax-* tokens. A longer scope wins over a
// shorter one it extends (support.type.property-name over support.type).
const theme: ThemeRegistration = {
  name: "lewui",
  type: "dark",
  fg: plain,
  bg: "transparent",
  colors: { "editor.foreground": plain, "editor.background": "transparent" },
  tokenColors: [
    rule(
      [
        "punctuation",
        "keyword.operator",
        "meta.brace",
        "punctuation.definition.tag",
      ],
      "punctuation",
    ),
    rule(
      [
        "keyword",
        "storage",
        "variable.language",
        "keyword.operator.new",
        "keyword.operator.expression",
        "keyword.operator.word",
        "keyword.operator.logical.python",
        "markup.heading",
        "markup.deleted",
        "punctuation.definition.deleted",
      ],
      "keyword",
    ),
    rule(
      [
        "string",
        "punctuation.definition.string",
        "markup.inserted",
        "punctuation.definition.inserted",
        "markup.inline.raw",
        "markup.fenced_code",
      ],
      "string",
    ),
    rule(
      [
        "entity.name.function",
        "support.function",
        "variable.function",
        "entity.name.command",
        "meta.function-call.generic",
        "entity.other.attribute-name.class.css",
        "entity.other.attribute-name.id.css",
        "entity.other.attribute-name.pseudo-class",
        "entity.other.attribute-name.pseudo-element",
      ],
      "function",
    ),
    rule(
      [
        "entity.name.type",
        "entity.name.class",
        "entity.name.namespace",
        "entity.other.inherited-class",
        "support.type",
        "support.class",
        "entity.name.tag",
      ],
      "type",
    ),
    rule(
      [
        "constant",
        "support.constant",
        "variable.other.enummember",
        "keyword.other.unit",
        "constant.other.option",
      ],
      "constant",
    ),
    rule(
      [
        "variable.other.property",
        "variable.other.object.property",
        "support.variable.property",
        "support.type.property-name",
        "punctuation.support.type.property-name",
        "meta.object-literal.key",
        "entity.other.attribute-name",
        "entity.name.tag.yaml",
        "markup.underline.link",
        "string.other.link",
      ],
      "property",
    ),
    rule(
      [
        "comment",
        "punctuation.definition.comment",
        "meta.diff.header",
        "meta.diff.range",
        "meta.diff.index",
      ],
      "comment",
    ),
    // A command's bare arguments read as plain words, not strings.
    { scope: ["string.unquoted.argument"], settings: { foreground: plain } },
  ],
};

let grammars: Record<string, GrammarLoader> = { ...builtIn };
let core: Promise<HighlighterCore> | null = null;
let ready: HighlighterCore | null = null;
// Each loaded grammar's Shiki name, and the loads under way.
const names = new Map<string, string>();
const loading = new Map<string, Promise<boolean>>();

function createCore(): Promise<HighlighterCore> {
  core ??= Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
  ]).then(async ([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) => {
    ready = await createHighlighterCore({
      themes: [theme],
      langs: [],
      engine: createJavaScriptRegexEngine(),
    });
    return ready;
  });
  return core;
}

function grammarOf(name: string): string | null {
  const key = name.trim().toLowerCase();
  const grammar = aliases[key] && !(key in grammars) ? aliases[key] : key;
  return grammar in grammars ? grammar : null;
}

async function load(grammar: string): Promise<boolean> {
  if (names.has(grammar)) return true;
  const loader = grammars[grammar];
  if (!loader) return false;
  let pending = loading.get(grammar);
  if (!pending) {
    pending = (async () => {
      try {
        const [highlighter, module] = await Promise.all([createCore(), loader()]);
        const registrations = Array.isArray(module) ? module : module.default;
        await highlighter.loadLanguage(...registrations);
        // A grammar module lists the grammars it embeds first, itself last.
        names.set(grammar, registrations[registrations.length - 1]!.name);
        return true;
      } catch {
        // No shiki, or a grammar that failed: the code stays plain.
        return false;
      } finally {
        loading.delete(grammar);
      }
    })();
    loading.set(grammar, pending);
  }
  return pending;
}

function tokenize(
  code: string,
  grammar: string,
  state?: HighlightState,
): { lines: HighlightLine[]; state: HighlightState } | null {
  const lang = names.get(grammar);
  if (!ready || !lang) return null;
  try {
    const result = ready.codeToTokens(code, {
      lang,
      theme: "lewui",
      grammarState:
        state && state.grammar === grammar ? (state.data as GrammarState) : undefined,
    });
    const lines = result.tokens.map((line) => {
      const out: HighlightLine = [];
      for (const token of line) {
        const color = token.color && token.color !== plain ? token.color : undefined;
        const last = out[out.length - 1];
        // Neighbours in one colour render as one span.
        if (last && last.color === color) last.content += token.content;
        else out.push(color ? { content: token.content, color } : { content: token.content });
      }
      return out;
    });
    return { lines, state: { grammar, data: result.grammarState } };
  } catch {
    return null;
  }
}

const highlighter: Highlighter = {
  grammar: grammarOf,
  loaded: (grammar) => !!ready && names.has(grammar),
  load,
  tokenize,
};

/**
 * Turns on syntax highlighting in every CodeBlock and CodeTabs. Call it
 * once, in the app's entry; Shiki loads on the first highlighted block.
 * `grammars` adds grammars beyond lewui's, each loaded when first used.
 */
export function enableHighlighting(options: HighlightingOptions = {}): void {
  if (options.grammars) {
    const added = Object.fromEntries(
      Object.entries(options.grammars).map(([name, loader]) => [
        name.trim().toLowerCase(),
        loader,
      ]),
    );
    for (const name of Object.keys(added)) names.delete(name);
    grammars = { ...grammars, ...added };
  }
  // A new object each call, so blocks on screen try the new grammars.
  setHighlighter({ ...highlighter });
}
