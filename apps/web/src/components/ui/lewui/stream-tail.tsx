// Source: ui.harlew.com
// Component: stream-tail
// Version: 0.12.0

import { useLayoutEffect, useRef, useState } from "react";
import { animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { springs } from "@/lib/lewui/transitions";

/** A line of the text by where it starts and ends, and its title if it is one. */
export type TailLine = { start: number; end: number; title?: string };

/**
 * The last `count` non-blank lines, keyed by where they start so they keep
 * their nodes as the text grows. It reads back from the end, so a long log
 * costs only its tail.
 */
export function tailLines(
  text: string,
  count: number,
  titleOf?: (line: string) => string | undefined,
): TailLine[] {
  const lines: TailLine[] = [];
  let end = text.length;
  while (lines.length < count && end >= 0) {
    const start = end === 0 ? 0 : text.lastIndexOf("\n", end - 1) + 1;
    const raw = text.slice(start, end);
    if (raw.trim() !== "") lines.unshift({ start, end, title: titleOf?.(raw) });
    if (start === 0) break;
    end = start - 1;
  }
  return lines;
}

/**
 * Where the text grew, so a tail can fade each new chunk in. A rewrite
 * (shorter text) starts over.
 */
export function useGrowthMarks(text: string): number[] {
  const [trail, setTrail] = useState({ end: text.length, marks: [] as number[] });
  if (trail.end !== text.length)
    setTrail(
      text.length > trail.end
        ? { end: text.length, marks: [...trail.marks.slice(-200), trail.end] }
        : { end: text.length, marks: [] },
    );
  return trail.marks;
}

// A line cut where the text grew, so each new chunk is its own node and
// fades in once (`ui-stream-word`); the reduced-motion styles drop the fade.
function segments(
  text: string,
  line: TailLine,
  marks: number[],
  clean: (text: string) => string,
) {
  const bounds = [
    line.start,
    ...marks.filter((mark) => mark > line.start && mark < line.end),
    line.end,
  ];
  return bounds.slice(0, -1).map((start, index) => (
    <span key={start} className="ui-stream-word">
      {clean(text.slice(start, bounds[index + 1]))}
    </span>
  ));
}

const same = (text: string) => text;

/**
 * The newest lines of streaming text, anchored to the bottom of a box whose
 * height and fade the caller sets. When the text outgrows the box, it is set
 * back where it was and glides up on the follow spring. Each new chunk fades
 * in once.
 */
export function StreamTail({
  text,
  marks,
  count = 3,
  titleOf,
  clean = same,
  className,
  lineClassName = "block",
}: {
  text: string;
  /** Where the text grew, from `useGrowthMarks`. */
  marks: number[];
  /** How many lines to render. */
  count?: number;
  /** A line that is a title, shown whole and in medium weight. */
  titleOf?: (line: string) => string | undefined;
  /** Turns a piece of a line into what shows. */
  clean?: (text: string) => string;
  /** The box: its height, mask, type and colour. */
  className?: string;
  lineClassName?: string;
}) {
  const reduce = useReducedMotion() ?? false;
  const boxRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const y = useMotionValue(0);
  const height = useRef<number | null>(null);

  useLayoutEffect(() => {
    const box = boxRef.current;
    const content = contentRef.current;
    if (!box || !content) return;
    const next = content.offsetHeight;
    const previous = height.current;
    height.current = next;
    if (previous === null || reduce) return;
    // While the box can still grow it does; only the overflow beyond what
    // was showing moves the text.
    const shift = next - Math.max(previous, box.clientHeight);
    if (shift <= 0) return;
    y.jump(y.get() + shift);
    animate(y, 0, springs.follow);
  });

  const lines = tailLines(text, count, titleOf);

  return (
    <div ref={boxRef} className={cx("flex flex-col justify-end overflow-hidden", className)}>
      <motion.div ref={contentRef} style={{ y }} className="shrink-0">
        {lines.map((line) =>
          line.title ? (
            <span key={line.start} className="ui-stream-word block font-medium">
              {line.title}
            </span>
          ) : (
            <span key={line.start} className={lineClassName}>
              {segments(text, line, marks, clean)}
            </span>
          ),
        )}
      </motion.div>
    </div>
  );
}

// Control sequences a terminal acts on rather than prints: colours and
// cursor moves (CSI), titles and links (OSC), and two-byte escapes. One cut
// off at the end of a chunk waits for the rest.
const escapes =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const partialEscape = /\u001b(?:\[[0-?]*[ -/]*|\][^\u0007\u001b]*)?$/;

/**
 * Command output as a terminal would leave it on screen: escape codes
 * removed, and each line only what follows its last carriage return (a
 * progress bar redrawn in place reads as its latest state).
 */
export function terminalText(raw: string): string {
  const text = raw.replace(escapes, "").replace(partialEscape, "");
  if (!text.includes("\r")) return text;
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const trimmed = line.replace(/\r+$/, "");
      return trimmed.slice(trimmed.lastIndexOf("\r") + 1);
    })
    .join("\n");
}
