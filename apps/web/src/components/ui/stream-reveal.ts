// Source: ui.harlew.com
// Component: stream-reveal
// Version: 0.12.0

import { useEffect, useMemo, useRef, useState } from "react";

/** One released run of whole words. */
export interface StreamRevealChunk {
  /** Stable for the life of the chunk; use it as a React key. */
  id: number;
  /** The chunk's source text, including the whitespace that follows it. */
  text: string;
  /** How many words the chunk carries. */
  words: number;
}

export interface StreamRevealOptions {
  /**
   * Whether text is still arriving. When false the rest is released at once,
   * with no further pacing. @default true
   */
  active?: boolean;
  /** Milliseconds between chunks. @default 34 */
  intervalMs?: number;
  /** Fewest words in a chunk, unless the stream has ended. @default 3 */
  minWords?: number;
  /** Most words in a chunk. @default 8 */
  maxWords?: number;
  /**
   * Force the reduced-motion path (no pacing). By default the hook reads
   * `prefers-reduced-motion`.
   */
  reducedMotion?: boolean;
}

export interface StreamRevealResult {
  /** The part of the source that may be rendered now. */
  text: string;
  /** The chunks released so far, oldest first. */
  chunks: StreamRevealChunk[];
  /** Whether some of the source is still held back. */
  revealing: boolean;
}

const defaultReducedMotion = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Word {
  start: number;
  end: number;
}

/** Word boundaries in `text`, with whitespace kept outside the word. */
function wordsIn(text: string): Word[] {
  const words: Word[] = [];
  for (const match of text.matchAll(/\S+/g)) {
    const start = match.index;
    if (start == null) continue;
    words.push({ start, end: start + match[0].length });
  }
  return words;
}

interface Line {
  start: number;
  /** The index just past the newline, or the end of the text. */
  end: number;
  text: string;
  complete: boolean;
}

function linesIn(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const complete = newline !== -1;
    const end = complete ? newline + 1 : text.length;
    lines.push({
      start,
      end,
      text: text.slice(start, complete ? newline : text.length),
      complete,
    });
    start = end;
  }
  return lines;
}

function isFence(line: string): boolean {
  return /^\s*(```|~~~)/.test(line);
}

function isHeading(line: string): boolean {
  return /^\s*#{1,6}\s/.test(line);
}

function isTableRow(line: string): boolean {
  return /^\s*\|/.test(line);
}

// A list or quote marker: `- `, `1. `, `> `, or a list inside a quote.
const blockMarker =
  /^\s*(?:(?:>\s*)+(?:(?:[-*+]|\d+[.)])\s+)?|(?:[-*+]|\d+[.)])\s+)/;

/**
 * Whether a list item or quote line has a complete word after its marker,
 * so it may stream on like a paragraph. `null` when the line is neither.
 */
function markerWordComplete(line: string): boolean | null {
  const marker = blockMarker.exec(line);
  if (!marker) return null;
  return /^\S+\s/.test(line.slice(marker[0].length));
}

/**
 * The length of the source that may be revealed without showing a
 * half-built block. Paragraph lines grow word by word, and so do list items
 * and quotes once the marker's first word is complete. A heading, table row
 * or code line waits for its newline; a table's header waits for its
 * separator row; a code fence waits for its first code line.
 */
export function safeRevealEnd(source: string): number {
  const lines = linesIn(source);
  const last = lines.at(-1);
  if (!last) return source.length;

  const complete = last.complete ? lines : lines.slice(0, -1);

  // The fence line of a code block that has not closed yet.
  let openFence: Line | undefined;
  for (const line of complete)
    if (isFence(line.text)) openFence = openFence ? undefined : line;

  if (openFence) {
    // The frame waits for its first whole line of code.
    if (complete.at(-1) === openFence) return openFence.start;
    return last.complete ? source.length : last.start;
  }

  // A table header shows with its separator row, never alone.
  const lastComplete = complete.at(-1);
  if (lastComplete && isTableRow(lastComplete.text)) {
    const before = complete.at(-2);
    if (!before || !isTableRow(before.text)) return lastComplete.start;
  }

  if (last.complete) return source.length;

  if (isFence(last.text) || isHeading(last.text) || isTableRow(last.text))
    return last.start;

  return markerWordComplete(last.text) === false ? last.start : source.length;
}

/** The first line end after `start` that is safe to reveal up to. */
function firstSafeLineEnd(source: string, start: number, allowed: number) {
  let newline = source.indexOf("\n", start);
  while (newline !== -1 && newline + 1 < allowed) {
    const end = newline + 1;
    if (safeRevealEnd(source.slice(0, end)) === end) return end;
    newline = source.indexOf("\n", end);
  }
  return allowed;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface TakeOptions {
  minWords: number;
  maxWords: number;
  /** The run starts inside an open code fence. */
  inFence: boolean;
}

function count(text: string, character: string): number {
  let total = 0;
  for (const value of text) if (value === character) total += 1;
  return total;
}

/** Whether `text` ends inside a code fence. */
function endsInFence(text: string): boolean {
  let open = false;
  for (const line of linesIn(text))
    if (line.complete && isFence(line.text)) open = !open;
  return open;
}

/**
 * Whether inline markdown in `text` is complete, not split mid-construct.
 * Fence lines and code are not markdown, so a backtick or `*` in code
 * never holds a chunk back; `inFence` says the text starts inside one.
 */
export function isInlineSafe(text: string, inFence = false): boolean {
  let fence = inFence;
  const prose: string[] = [];
  for (const line of text.split("\n")) {
    if (isFence(line)) fence = !fence;
    else if (!fence) prose.push(line);
  }
  // A bullet or heading marker is structure, not emphasis.
  const content = prose
    .join("\n")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/^\s*#{1,6}\s+/gm, "");
  return (
    count(content, "*") % 2 === 0 &&
    count(content, "`") % 2 === 0 &&
    count(content, "~") % 2 === 0 &&
    count(content, "[") === count(content, "]")
  );
}

/**
 * Take the next chunk from `pending`: whole words, 3 to 8 by default. A
 * burst is drained at the maximum chunk size, which is the catch-up path.
 * The chunk never stops in the middle of bold, code, a link or a citation.
 */
function takeChunk(
  pending: string,
  { minWords, maxWords, inFence }: TakeOptions,
): { length: number; words: number } | null {
  if (pending.length === 0) return null;
  const words = wordsIn(pending);
  if (words.length === 0) {
    // A newline or indentation between lines: release it so the next line
    // can be parsed.
    return { length: pending.length, words: 0 };
  }

  // A complete structural line may be shorter than the minimum, and the last
  // few words of a stream are released in a shorter final chunk.
  if (words.length < minWords && !pending.endsWith("\n")) return null;

  let count = clamp(words.length, minWords, maxWords);
  while (count > 0) {
    // Carry the whitespace after the last word, so a line's newline belongs
    // to the chunk that completes it.
    const end = words[count]?.start ?? pending.length;
    if (isInlineSafe(pending.slice(0, end), inFence))
      return { length: end, words: count };
    count -= 1;
  }
  return null;
}

/**
 * Reveals a streaming source in small runs of whole words. A request clock
 * commits about every 34 ms, and each commit is 3 to 8 words; a burst is
 * drained at 8 words per tick. List items and quotes stream once their
 * marker's first word is complete; headings, table rows and code lines are
 * held until their line is complete, and a table header until its separator
 * row. Under reduced motion, or when
 * `active` turns false, the source appears at once.
 */
export function useStreamReveal(
  source: string,
  {
    active = true,
    intervalMs = 34,
    minWords = 3,
    maxWords = 8,
    reducedMotion,
  }: StreamRevealOptions = {},
): StreamRevealResult {
  const reduce = reducedMotion ?? defaultReducedMotion();
  const [chunks, setChunks] = useState<StreamRevealChunk[]>([]);
  const [committed, setCommitted] = useState("");
  const nextId = useRef(0);
  const timer = useRef<number | null>(null);
  const sourceRef = useRef(source);
  const committedRef = useRef("");
  // The newest tick, so a pending timer always runs with current options.
  const tickRef = useRef<() => void>(() => {});

  // The clock outlives each append; only unmounting stops it.
  useEffect(
    () => () => {
      if (timer.current != null) window.clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  useEffect(() => {
    // A new or rewritten source starts over; an append keeps what is on
    // screen. This runs before the first tick of the new source.
    if (!source.startsWith(committedRef.current)) {
      committedRef.current = "";
      setCommitted("");
      setChunks([]);
      nextId.current = 0;
    }
    sourceRef.current = source;

    if (reduce || !active) {
      if (timer.current != null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
      // The stream is over (or motion is reduced): show everything, in one
      // chunk, without a fade.
      const rest = sourceRef.current.slice(committedRef.current.length);
      if (rest.length > 0) {
        const chunk: StreamRevealChunk = {
          id: nextId.current++,
          text: rest,
          words: wordsIn(rest).length,
        };
        committedRef.current = sourceRef.current;
        setChunks((current) => [...current, chunk]);
        setCommitted(sourceRef.current);
      }
      return;
    }

    const schedule = () => {
      timer.current = window.setTimeout(() => tickRef.current(), intervalMs);
    };

    tickRef.current = () => {
      timer.current = null;
      const current = sourceRef.current;
      const start = committedRef.current.length;
      if (start >= current.length) return;

      const allowed = safeRevealEnd(current);
      const pending = current.slice(start, allowed);
      const take = takeChunk(pending, {
        minWords,
        maxWords,
        inFence: endsInFence(committedRef.current),
      });
      if (!take) return;

      // A chunk must not stop inside a heading, table row or code line, or
      // before a list item's first word. Keep the last safe point and reveal
      // the rest on the next tick.
      const candidateEnd = start + take.length;
      const candidateSafeEnd = safeRevealEnd(current.slice(0, candidateEnd));
      let length = take.length;
      if (candidateSafeEnd < candidateEnd) {
        if (candidateSafeEnd > start) length = candidateSafeEnd - start;
        else if (allowed > start) {
          // The candidate is inside the first held block of the pending run
          // (a heading, a row, a table header and its separator). It is
          // complete further on, so release up to the first line end that is
          // safe; the next tick takes the next line.
          length = firstSafeLineEnd(current, start, allowed) - start;
        } else return;
      }

      const text = pending.slice(0, length);
      const chunk: StreamRevealChunk = {
        id: nextId.current++,
        text,
        words: wordsIn(text).length,
      };
      committedRef.current = current.slice(0, start + length);
      setChunks((existing) => [...existing, chunk]);
      setCommitted(committedRef.current);

      if (committedRef.current.length < safeRevealEnd(sourceRef.current))
        schedule();
    };

    // A tick already on its way keeps its time: restarting the clock on
    // every append would starve the reveal whenever deltas arrive faster
    // than the interval, and nothing would show until the stream paused.
    if (
      timer.current == null &&
      committedRef.current.length < safeRevealEnd(sourceRef.current)
    )
      schedule();
  }, [active, intervalMs, maxWords, minWords, reduce, source]);

  return useMemo(
    () => ({
      text: committed,
      chunks,
      revealing: committed !== source,
    }),
    [chunks, committed, source],
  );
}
