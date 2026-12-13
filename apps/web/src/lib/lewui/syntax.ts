// Source: ui.harlew.com
// Component: syntax
// Version: 0.12.0

// Syntax highlighting for CodeBlock and CodeTabs, without Shiki. An app
// turns it on with `enableHighlighting` (lib/highlighting.ts, imported as
// `@harlew-dev/lewui/highlight`), which installs a highlighter here; until
// then, or for a grammar it doesn't know, code renders plain. Nothing here
// imports shiki, so an app that never enables highlighting builds without
// it.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

/** A run of code in one colour: `color` is a `var(--syntax-*)`, or absent for plain text. */
export type HighlightToken = { content: string; color?: string };
export type HighlightLine = HighlightToken[];

/** Where tokenizing stopped, to continue from with the next lines (opaque). */
export type HighlightState = { readonly grammar: string; readonly data: unknown };

export type Highlighter = {
  /** The grammar a name refers to (`ts`, `TSX`, `shell`), or null if there is none. */
  grammar(name: string): string | null;
  /** Whether the grammar is loaded, so `tokenize` answers synchronously. */
  loaded(grammar: string): boolean;
  /** Loads the grammar (and the highlighter, the first time); false if it can't. */
  load(grammar: string): Promise<boolean>;
  /**
   * The code's lines as tokens, and the state at its end. Passing that
   * state with the code that follows continues where it stopped, so
   * streaming code can tokenize only its new lines. Null until the grammar
   * is loaded, or if tokenizing fails.
   */
  tokenize(
    code: string,
    grammar: string,
    state?: HighlightState,
  ): { lines: HighlightLine[]; state: HighlightState } | null;
};

let current: Highlighter | null = null;
const listeners = new Set<() => void>();

/** Installs the highlighter every code block uses. `enableHighlighting` calls it. */
export function setHighlighter(highlighter: Highlighter | null): void {
  current = highlighter;
  for (const listener of listeners) listener();
}

export function getHighlighter(): Highlighter | null {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The installed highlighter, re-rendering when one is installed. Null while server rendering. */
export function useHighlighter(): Highlighter | null {
  return useSyncExternalStore(subscribe, getHighlighter, () => null);
}

// The installed highlighter, the grammar `name` names, and whether it is
// loaded; starts loading it, and re-renders when it has.
function useGrammar(name: string | undefined) {
  const highlighter = useHighlighter();
  const grammar = highlighter && name ? highlighter.grammar(name) : null;
  const [, setLoads] = useState(0);
  const ready = !!highlighter && !!grammar && highlighter.loaded(grammar);

  useEffect(() => {
    if (!highlighter || !grammar || ready) return;
    let cancelled = false;
    highlighter.load(grammar).then(
      (loaded) => {
        if (loaded && !cancelled) setLoads((count) => count + 1);
      },
      // Highlighting is an enhancement: the plain code stays.
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [highlighter, grammar, ready]);

  return ready ? { highlighter: highlighter!, grammar: grammar! } : null;
}

/**
 * `code` as highlighted lines in the grammar `name` names, or null: no
 * highlighter, no name, an unknown grammar, or one still loading. Once the
 * grammar is loaded it tokenizes during render, so a block that remounts
 * or whose code changes never shows a plain frame.
 */
export function useHighlight(
  code: string,
  name: string | undefined,
): HighlightLine[] | null {
  const loaded = useGrammar(name);
  return useMemo(
    () => (loaded ? (loaded.highlighter.tokenize(code, loaded.grammar)?.lines ?? null) : null),
    [loaded?.highlighter, loaded?.grammar, code],
  );
}

type CachedLine = { text: string; tokens: HighlightLine; state: HighlightState };

/**
 * `lines` highlighted one by one, for code that grows a line at a time
 * (streamed fences): each line is tokenized once, from the state the line
 * before ended in, so a construct one line opens (a template string, a
 * block comment) carries on into the next, and only new or changed lines
 * cost anything. Null as for `useHighlight`.
 */
export function useHighlightLines(
  lines: readonly string[],
  name: string | undefined,
): HighlightLine[] | null {
  const loaded = useGrammar(name);
  const cache = useRef<{
    highlighter: Highlighter;
    grammar: string;
    lines: CachedLine[];
  } | null>(null);
  if (!loaded) return null;
  const { highlighter, grammar } = loaded;
  const previous =
    cache.current?.highlighter === highlighter && cache.current.grammar === grammar
      ? cache.current.lines
      : [];
  // Keep the lines that haven't changed; tokenize from the first that has.
  let same = 0;
  while (same < previous.length && same < lines.length && previous[same]!.text === lines[same]) {
    same += 1;
  }
  const next = previous.slice(0, same);
  for (let index = same; index < lines.length; index += 1) {
    const result = highlighter.tokenize(lines[index]!, grammar, next[index - 1]?.state);
    if (!result) return null;
    next.push({ text: lines[index]!, tokens: result.lines[0] ?? [], state: result.state });
  }
  // A cache of pure results, so writing it during render is safe: any
  // render reads back only prefixes that are still correct.
  cache.current = { highlighter, grammar, lines: next };
  return next.map((line) => line.tokens);
}
