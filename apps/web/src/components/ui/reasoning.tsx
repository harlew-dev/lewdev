// Source: ui.harlew.com
// Component: reasoning
// Version: 0.12.0

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cx } from "@/lib/lewui/cx";
import { RollingNumber } from "@/components/ui/rolling-number";
import { TextShimmer } from "@/components/ui/text-shimmer";
import { Icon } from "@/components/ui/icon";
import { AnimatedHeight } from "@/components/ui/animated-height";
import { formatDuration } from "@/components/ui/format-duration";
import { StatusLabel } from "@/components/ui/lewui/status-label";
import { safeRevealEnd } from "@/components/ui/stream-reveal";
import { StreamTail, useGrowthMarks } from "@/components/ui/lewui/stream-tail";

/** Where the reasoning is: still thinking, settled, cut short or failed. */
export type ReasoningState = "streaming" | "done" | "stopped" | "error";

/** The words the block shows, for apps that translate them. */
export type ReasoningLabels = {
  /** The shimmering word while the model thinks. @default "Thinking" */
  thinking?: string;
  /** The settled label, given a duration such as `4s`. */
  thoughtFor?: (duration: string) => string;
  /** Settled in under a second. @default "Thought briefly" */
  thoughtBriefly?: string;
  /** Settled with no known duration (history without one). @default "Thought" */
  thought?: string;
  /** Stopped by the reader, given a duration such as `4s`. */
  stoppedAfter?: (duration: string) => string;
  /** Stopped with no known duration. @default "Stopped" */
  stopped?: string;
  /** The stream failed while thinking. @default "Thinking interrupted" */
  interrupted?: string;
  /** The error state's action. @default "Retry" */
  retry?: string;
};

const defaultLabels: Required<ReasoningLabels> = {
  thinking: "Thinking",
  thoughtFor: (duration) => `Thought for ${duration}`,
  thoughtBriefly: "Thought briefly",
  thought: "Thought",
  stoppedAfter: (duration) => `Stopped after ${duration}`,
  stopped: "Stopped",
  interrupted: "Thinking interrupted",
  retry: "Retry",
};

/** One step of opened reasoning: an optional title and its paragraphs. */
export type ReasoningStep = { title?: string; paragraphs: string[] };

// A line that is a step title on its own: `## Heading` or `**Heading**`
// (a trailing colon allowed). Bold inside a sentence is not a title.
function titleOf(line: string): string | undefined {
  const match = /^\s*(?:#{1,6}\s+(.+?)[\s#]*|\*\*([^*]+?)\*\*:?\s*)$/.exec(line);
  return (match?.[1] ?? match?.[2])?.trim() || undefined;
}

/**
 * Splits reasoning into steps. A `**Heading**` or `## Heading` line starts a
 * titled step; blank lines split paragraphs. Text before the first title,
 * or text with no titles at all, is an untitled step of plain paragraphs.
 */
export function parseReasoningSteps(text: string): ReasoningStep[] {
  const steps: ReasoningStep[] = [];
  let step: ReasoningStep | undefined;
  let lines: string[] = [];
  const flush = () => {
    if (lines.length === 0) return;
    if (!step) {
      step = { paragraphs: [] };
      steps.push(step);
    }
    step.paragraphs.push(lines.join("\n"));
    lines = [];
  };
  for (const line of text.split("\n")) {
    const title = titleOf(line);
    if (title) {
      flush();
      step = { title, paragraphs: [] };
      steps.push(step);
    } else if (line.trim() === "") flush();
    else lines.push(line);
  }
  flush();
  return steps;
}

/**
 * How much of streaming reasoning may show. On top of `safeRevealEnd` (a
 * half-built heading, list item or code line waits for its newline), a line
 * that opens with `**` waits until text follows the closing `**` or the line
 * ends, since it may be a step title, and an unclosed `**` is held back, so a
 * stray marker never flashes.
 */
export function reasoningRevealEnd(text: string): number {
  const end = safeRevealEnd(text);
  // Only the last, unfinished line can be mid-marker.
  if (end === 0 || end < text.length || text.endsWith("\n")) return end;
  const lineStart = text.lastIndexOf("\n", end - 1) + 1;
  let line = text.slice(lineStart, end);
  if (/^\s*\*\*[^*]*\**\s*$/.test(line)) return lineStart;
  // A lone trailing `*` may be the first half of `**`.
  if ((line.match(/\*/g)?.length ?? 0) % 2 === 1)
    line = line.replace(/\*+$/, "");
  const markers = line.split("**").length - 1;
  return lineStart + (markers % 2 === 1 ? line.lastIndexOf("**") : line.length);
}

// The settled seconds: rounded, at least 1, minutes past a minute.
function wholeSeconds(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : formatDuration(seconds * 1000);
}

function settledLabel(
  state: ReasoningState,
  spentMs: number | null,
  labels: Required<ReasoningLabels>,
): string {
  if (state === "error") return labels.interrupted;
  if (state === "stopped")
    return spentMs === null ? labels.stopped : labels.stoppedAfter(wholeSeconds(spentMs));
  if (spentMs === null) return labels.thought;
  if (spentMs < 1000) return labels.thoughtBriefly;
  return labels.thoughtFor(wholeSeconds(spentMs));
}

// Bold and code inside a step's paragraph. Anything else stays as written.
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((piece, index) => {
    if (piece.length > 4 && piece.startsWith("**") && piece.endsWith("**"))
      return (
        <strong key={index} className="font-medium text-foreground">
          {piece.slice(2, -2)}
        </strong>
      );
    if (piece.length > 2 && piece.startsWith("`") && piece.endsWith("`"))
      return (
        <code key={index} className="font-mono text-[0.9em]">
          {piece.slice(1, -1)}
        </code>
      );
    return piece;
  });
}

// The preview is plain text: markers come off, wherever a chunk split them.
function plain(text: string): string {
  return text.replace(/\*\*|__|`/g, "");
}

function ReasoningSteps({ steps }: { steps: ReasoningStep[] }) {
  return (
    <div className="space-y-3 border-s border-border ps-3 text-sm/6 text-muted-foreground">
      {steps.map((step, index) => (
        <div key={index} data-slot="reasoning-step" className="space-y-1">
          {step.title && (
            <p className="relative text-sm/5 font-medium text-foreground">
              {/* A square marker centred on the rail. It marks a step and
                  is not a control, so it stays square in every style. */}
              <span
                aria-hidden="true"
                // theme-lint-ignore-next-line
                className="absolute -start-[15px] top-1/2 size-[5px] -translate-y-1/2 rounded-[1px] bg-muted-foreground/50"
              />
              {step.title}
            </p>
          )}
          {step.paragraphs.map((paragraph, at) => (
            <p key={at} className="whitespace-pre-wrap">
              {inline(paragraph)}
            </p>
          ))}
        </div>
      ))}
    </div>
  );
}

const pressable =
  "cursor-default transition-colors duration-(--ui-duration-press) ease-out hover:bg-accent hover:text-foreground focus-visible:focus-ring";

/**
 * The model's reasoning, folded under a status line. While it streams,
 * “Thinking” shimmers with an elapsed-seconds counter and a two-line live
 * preview runs under it. When the answer starts the preview folds away and
 * the label morphs to “Thought for Ns”. Opened, the reasoning reads as
 * titled steps on a quiet rail. A stopped or failed think says so, and a
 * failure can offer Retry. The header is 28px tall in every state.
 */
export function Reasoning({
  text,
  state = "done",
  duration,
  defaultOpen = false,
  preview = true,
  onRetry,
  reason,
  labels: labelOverrides,
  className,
}: {
  /** The reasoning text. `**Heading**` and `## Heading` lines become steps. */
  text: string;
  /** `streaming` while the model thinks; `stopped` and `error` end it early. */
  state?: ReasoningState;
  /**
   * The settled duration in seconds (fractions are fine, as from
   * `reasoningMs / 1000`). Defaults to the time the block watched.
   */
  duration?: number;
  /** Open on first render. The block stays closed by default, even while it streams. */
  defaultOpen?: boolean;
  /** Show the two-line live preview while thinking. @default true */
  preview?: boolean;
  /** Shows Retry in the error state. */
  onRetry?: () => void;
  /** Why it failed, shown muted next to the error label. */
  reason?: ReactNode;
  labels?: ReasoningLabels;
  className?: string;
}) {
  const id = useId();
  const labels = { ...defaultLabels, ...labelOverrides };
  const [open, setOpen] = useState(defaultOpen);
  const [elapsed, setElapsed] = useState<number | null>(null);

  // Time the thinking from when it first starts. A brief state flicker must
  // not restart the clock, and the settled label keeps the final count.
  const startedAt = useRef<number | null>(null);
  useEffect(() => {
    if (state !== "streaming") {
      const start = startedAt.current;
      if (start !== null) setElapsed(Date.now() - start);
      return;
    }
    const start = (startedAt.current ??= Date.now());
    const tick = () => setElapsed(Date.now() - start);
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [state]);

  const streaming = state === "streaming";
  const shown = streaming ? text.slice(0, reasoningRevealEnd(text)) : text;

  // Where the shown text grew, so the preview can fade each chunk in.
  const marks = useGrowthMarks(shown);

  const spentMs = duration !== undefined ? duration * 1000 : elapsed;
  const label = streaming ? labels.thinking : settledLabel(state, spentMs, labels);
  const seconds = Math.floor((elapsed ?? 0) / 1000);
  // A settled block with no text has nothing to open. While thinking it is
  // a button from the start, so the first chunk does not remount the label.
  const expandable = streaming || text.trim().length > 0;
  const steps = open && expandable ? parseReasoningSteps(shown) : [];

  const header = (
    <>
      {(state === "stopped" || state === "error") && (
        <Icon
          name="alert"
          aria-hidden="true"
          className={cx(
            "size-3.5 shrink-0",
            state === "error" && "text-danger-600 dark:text-danger-400",
          )}
        />
      )}
      <StatusLabel labelKey={streaming ? "thinking" : label}>
        {streaming ? (
          <span className="inline-flex items-baseline gap-1">
            <TextShimmer className="font-medium text-foreground">
              {labels.thinking}
            </TextShimmer>
            {/* Room for two digits, so the first tick does not shift the chevron. */}
            <span className="inline-block min-w-[2.5ch] tabular-nums">
              <RollingNumber value={seconds} />s
            </span>
          </span>
        ) : (
          <span
            className={cx("font-medium", state === "error" && "text-foreground")}
          >
            {label}
          </span>
        )}
      </StatusLabel>
      {expandable && (
        <Icon
          name="chevron-right"
          aria-hidden="true"
          className={cx(
            "size-3.5 shrink-0 transition-transform duration-(--ui-duration-press) ease-out",
            open ? "rotate-90" : "rtl:rotate-180",
          )}
        />
      )}
    </>
  );

  const toggleClasses =
    "-ms-1.5 inline-flex h-7 min-w-0 shrink-0 items-center gap-1 rounded-control px-control-1.5 text-sm/5 text-muted-foreground";

  return (
    <div
      data-slot="reasoning"
      data-state={state}
      className={cx("w-full min-w-0", className)}
    >
      <div className="flex h-7 min-w-0 items-center gap-2">
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => setOpen((value) => !value)}
            className={cx(toggleClasses, pressable)}
          >
            {header}
          </button>
        ) : (
          <span className={toggleClasses}>{header}</span>
        )}
        {state === "error" && reason && (
          <span className="min-w-0 truncate text-sm/5 text-muted-foreground">
            {reason}
          </span>
        )}
        {state === "error" && onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className={cx(
              "ms-auto inline-flex h-7 shrink-0 items-center rounded-control px-control-2 text-sm/5 font-medium text-foreground",
              pressable,
            )}
          >
            {labels.retry}
          </button>
        )}
      </div>
      <AnimatedHeight
        open={preview && streaming && !open && shown.trim().length > 0}
        data-slot="reasoning-preview"
        aria-hidden="true"
        className="pt-0.5"
      >
        {/* The two newest lines, anchored to the bottom; the top of two
            fades out, a single line shows in full. */}
        <StreamTail
          text={shown}
          marks={marks}
          titleOf={titleOf}
          clean={plain}
          className={cx(
            "max-h-12 border-s border-border ps-3 text-sm/6 text-muted-foreground",
            "[mask-image:linear-gradient(to_bottom,transparent_calc(100%_-_3rem),black_calc(100%_-_1.65rem))]",
          )}
        />
      </AnimatedHeight>
      <AnimatedHeight
        open={open && expandable}
        id={id}
        role="region"
        aria-label="Reasoning"
        className="pt-1"
      >
        <ReasoningSteps steps={steps} />
      </AnimatedHeight>
    </div>
  );
}
