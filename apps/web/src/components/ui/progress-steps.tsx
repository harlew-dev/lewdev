// Source: ui.harlew.com
// Component: progress-steps
// Version: 0.12.0

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AnimatePresence,
  motion,
  usePresence,
  useReducedMotion,
} from "motion/react";
import { animateHeight, type HeightRun } from "@/lib/lewui/animate-height";
import { cx } from "@/lib/lewui/cx";
import { easeOut } from "@/lib/lewui/transitions";
import { Badge } from "@/components/ui/badge";
import { ScrollArea, useStickToBottom } from "@/components/ui/scroll-area";
import { CopyFailure, useCopy } from "@/components/ui/copy-button";
import { Tooltip } from "@/components/ui/tooltip";
import { Clickable } from "@/components/ui/clickable";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { RollingNumber } from "@/components/ui/rolling-number";
import { TextShimmer } from "@/components/ui/text-shimmer";
import { AnimatedHeight } from "@/components/ui/animated-height";
import { formatDuration } from "@/components/ui/format-duration";
import { StatusLabel } from "@/components/ui/lewui/status-label";
import { settledCount, useStepChanges } from "@/components/ui/lewui/step-changes";
import { StepMarker } from "@/components/ui/lewui/step-marker";
import { stepTree, substepTree, treeBranch } from "@/components/ui/lewui/tree-branch";
import { StreamTail, tailLines, terminalText, useGrowthMarks } from "@/components/ui/lewui/stream-tail";

/** Where a step is: not started, running, finished, passed over or failed. */
export type ProgressStepState =
  | "pending"
  | "active"
  | "done"
  | "skipped"
  | "failed";

/** One step of `ProgressSteps`: a deploy stage, a migration, a task in an agent's plan. */
export interface ProgressStep {
  /** Stable across updates, so a revised step keeps its place. */
  id: string;
  title: string;
  state: ProgressStepState;
  /** The active step's live line; for a settled step, what it found. */
  detail?: string;
  /** Why a step failed or was skipped. */
  note?: string;
  /**
   * The step's log, such as build or command output, shown as plain text:
   * the newest lines while it runs, the last ones when it fails, all of it
   * when opened. Escape codes are removed, and a line redrawn with `\r`
   * shows its latest state.
   */
  output?: string;
  /** Smaller steps inside this one. */
  substeps?: ProgressStep[];
  /** `added` marks a step added once work had started. */
  origin?: "plan" | "added";
  /** The step's earlier title, when it was reworded. */
  revisedFrom?: string;
  durationMs?: number;
  /** The lane the step runs in, such as the sub-agent call working on it. */
  laneId?: string;
}

/** The words the steps show and announce, for apps that translate them. */
export type ProgressStepsLabels = {
  /** @default "Progress" */
  title?: string;
  /** Shown, shimmering, before there are any steps. @default "Planning" */
  planning?: string;
  /** The count in the header. @default "3 of 6" */
  progress?: (settled: number, total: number) => string;
  /** The row that holds folded finished steps. @default "3 steps done" */
  folded?: (count: number) => string;
  /** @default "Added" */
  added?: string;
  /** @default "Revised" */
  revised?: string;
  /** A revised step's earlier title. @default "Was: …" */
  was?: (title: string) => string;
  /** @default "Retry" */
  retry?: string;
  /** @default "Skip" */
  skip?: string;
  /** Names a step's opened output, before its title. @default "Output" */
  output?: string;
  /** The opened output's copy button. @default "Copy output" */
  copyOutput?: string;
  /** Shown when the clipboard refuses. @default "Couldn’t copy. Select the output and copy it instead." */
  copyFailed?: string;
  /** Each step's state, read after its title. */
  states?: Partial<Record<ProgressStepState | "stopped", string>>;
  /** Announced when the first steps arrive. */
  planned?: (count: number) => string;
  /** Announced when a step starts. */
  started?: (position: number, total: number, title: string) => string;
  /** Announced when a step fails. */
  failed?: (title: string) => string;
  /** Announced when the agent adds a step. */
  addedStep?: (title: string) => string;
  /** Announced when every step is done or skipped. @default "Plan complete" */
  complete?: string;
};

const stateWords: Record<ProgressStepState | "stopped", string> = {
  pending: "not started",
  active: "in progress",
  done: "done",
  skipped: "skipped",
  failed: "failed",
  stopped: "stopped",
};

const defaultLabels: Required<Omit<ProgressStepsLabels, "states">> = {
  title: "Progress",
  planning: "Planning",
  progress: (settled, total) => `${settled} of ${total}`,
  folded: (count) => `${count} ${count === 1 ? "step" : "steps"} done`,
  added: "Added",
  revised: "Revised",
  was: (title) => `Was: ${title}`,
  retry: "Retry",
  skip: "Skip",
  output: "Output",
  copyOutput: "Copy output",
  copyFailed: "Couldn’t copy. Select the output and copy it instead.",
  planned: (count) => `Plan with ${count} ${count === 1 ? "step" : "steps"}`,
  started: (position, total, title) =>
    `Started step ${position} of ${total}: ${title}`,
  failed: (title) => `Step failed: ${title}`,
  addedStep: (title) => `Step added: ${title}`,
  complete: "Plan complete",
};

type Words = typeof defaultLabels & {
  states: Record<ProgressStepState | "stopped", string>;
};

/** When finished steps fold into one row. */
export type ProgressStepsCollapse = "auto" | "always" | false;

// `auto` folds the finished steps at the top once there are this many, in a
// list longer than AUTO_FOLD_LONGER_THAN steps, so the work in progress
// stays near the header. A list that fits never folds, so a short job does
// not fold and unfold around its last step.
const AUTO_FOLD_AT = 3;
const AUTO_FOLD_LONGER_THAN = 6;
// A finished step folds its details this long after it settles, unless the
// reader opened or closed it.
const SETTLE_FOLD_MS = 450;
// The accent wash on an added step lasts this long (see --animate-wash).
const WASH_MS = 1800;

function isSettled(state: ProgressStepState): boolean {
  return state === "done" || state === "skipped";
}

const titleColours: Record<ProgressStepState, string> = {
  pending: "text-foreground",
  active: "font-medium text-foreground",
  done: "text-muted-foreground",
  skipped: "text-muted-foreground line-through decoration-foreground/40",
  failed: "text-foreground",
};

const smallButton = "h-7 px-2.5 text-caption sm:h-7 sm:px-2.5 sm:text-caption";

// The row's start padding plus the marker and its gap, so lines under a
// step's title line up with it.
const underTitle = "ps-8.5 pe-2";

// The trunk from an open step's marker to its substeps runs beside every
// line between them: a line 16px in (the marker's centre), the height of
// each element it passes. The row's part starts just under the marker.
const trunkLine =
  "relative before:pointer-events-none before:absolute before:start-[15.5px] before:border-s before:border-border";
const trunk = cx(trunkLine, "before:inset-y-0");
const rowTrunk = cx(
  trunkLine,
  "before:top-[calc(0.375rem*var(--ui-density)+1.125rem)] before:bottom-0",
);

const rowClasses = [
  "flex w-full items-start gap-2.5 rounded-item px-2 py-[calc(0.375rem*var(--ui-density))] text-start text-sm/5",
].join(" ");

const pressableRow = [
  "cursor-default transition-[background-color] duration-(--ui-duration-press) ease-out hover:bg-accent",
  "focus-visible:focus-ring",
].join(" ");

/**
 * A list item that grows in from 0 height when it arrives after the first
 * render, and shrinks away before it leaves (inside `AnimatePresence`); one
 * that comes back while leaving grows back from where it is. While a run is
 * in flight it follows its content (a detail line appearing). All on
 * `springs.follow`, with the helper `AnimatedHeight` uses, so it clips only
 * while it moves and rests at `auto`. Under reduced motion it appears and
 * goes at once. A plain element on purpose: a Motion component on the same
 * node would re-apply the animated height on every render.
 */
function StepItem({
  children,
  animateIn = true,
  ...rest
}: {
  children: ReactNode;
  animateIn?: boolean;
  "data-slot": string;
  "data-state"?: string;
}) {
  const reduce = useReducedMotion() ?? false;
  const [isPresent, safeToRemove] = usePresence();
  const ref = useRef<HTMLLIElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const run = useRef<HeightRun & { leaving: boolean }>({
    height: 0,
    reduce,
    leaving: false,
  });

  useLayoutEffect(() => {
    run.current.reduce = reduce;
  }, [reduce]);

  useLayoutEffect(() => {
    const box = ref.current;
    const content = contentRef.current;
    if (!box || !content) return;
    const state = run.current;
    if (animateIn) {
      box.style.height = "0px";
      animateHeight(box, state, content.offsetHeight, { fade: "in" });
    } else {
      state.height = content.offsetHeight;
    }
    // Retarget a run in flight when the content changes size; at rest the
    // box is `auto` and simply follows.
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const height = content.offsetHeight;
            if (state.leaving || height === state.height) return;
            if (!state.controls) {
              state.height = height;
              return;
            }
            animateHeight(box, state, height);
          });
    observer?.observe(content);
    return () => {
      observer?.disconnect();
      state.controls?.stop();
      state.controls = undefined;
    };
    // Mount only.
  }, []);

  useEffect(() => {
    const box = ref.current;
    const state = run.current;
    if (!box) return;
    if (!isPresent) {
      state.leaving = true;
      animateHeight(box, state, 0, { fade: "out", done: safeToRemove });
    } else if (state.leaving) {
      state.leaving = false;
      animateHeight(box, state, contentRef.current?.offsetHeight ?? 0, {
        fade: "in",
      });
    }
  }, [isPresent, safeToRemove]);

  return (
    <li ref={ref} {...rest}>
      <div ref={contentRef}>{children}</div>
    </li>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <Icon
      name="chevron-right"
      aria-hidden="true"
      className={cx(
        "mt-1 size-3 shrink-0 text-muted-foreground rtl:-scale-x-100",
        "transition-[rotate] duration-(--ui-duration-menu) ease-out",
        open && "rotate-90 rtl:-rotate-90",
      )}
    />
  );
}

/**
 * Whether a step's disclosure is open: open while the step works, or when
 * it failed, and folded shortly after it settles, until the reader opens or
 * closes it themselves. `opensWhileActive` is whether it has substeps to
 * follow while it works.
 */
function useStepDisclosure(state: ProgressStepState, opensWhileActive: boolean) {
  const [open, setOpen] = useState(
    () => opensWhileActive && (state === "active" || state === "failed"),
  );
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (touched) return;
    if (state === "active" && opensWhileActive) {
      setOpen(true);
      return;
    }
    if (!isSettled(state)) return;
    const timer = window.setTimeout(() => setOpen(false), SETTLE_FOLD_MS);
    return () => window.clearTimeout(timer);
  }, [state, opensWhileActive, touched]);

  const toggle = () => {
    setTouched(true);
    setOpen((value) => !value);
  };

  // Whether the body is on screen: from opening until its close has
  // finished, so the tree's lines stay while the substeps fold away.
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  const onClosed = () => {
    if (!open) setShown(false);
  };
  return { open, toggle, shown, onClosed };
}

// A substep's lines under its title start where the title does: the
// marker (14px) and its gap (8px).
const underSubstep = "ps-5.5";

/**
 * One substep: its marker and title, its live detail while active, its
 * note when it failed or was skipped, and its own substeps under it as a
 * tree. One with substeps of its own is a disclosure, opening and folding
 * as a step does.
 */
function Substep({
  step,
  words,
  stopped,
  className,
}: {
  step: ProgressStep;
  words: Words;
  stopped: boolean;
  className?: string;
}) {
  const id = useId();
  const children = step.substeps ?? [];
  const hasChildren = children.length > 0;
  const { open, toggle, shown, onClosed } = useStepDisclosure(step.state, hasChildren);
  const shownState = step.state === "active" && stopped ? "stopped" : step.state;
  const detail = step.state === "active" ? step.detail : undefined;
  const note =
    step.state === "failed" || step.state === "skipped" ? step.note : undefined;

  const row = (
    <>
      <StepMarker state={step.state} stopped={stopped} className="mt-0.75 size-3.5" />
      <span
        className={cx(
          "min-w-0",
          step.state === "active" ? "text-foreground" : "text-muted-foreground",
          step.state === "skipped" && "line-through decoration-foreground/40",
        )}
      >
        {step.title}
        <span className="sr-only">, {words.states[shownState]}</span>
      </span>
    </>
  );

  return (
    <li data-slot="progress-steps-substep" data-state={shownState} className={className}>
      {hasChildren ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={toggle}
          className={cx(
            "group/substep relative isolate flex w-full items-start gap-2 rounded-item text-start text-sm/5",
            "focus-visible:focus-ring",
          )}
        >
          {/* The hover tint reaches past the row, so the tree keeps its geometry. */}
          <span
            aria-hidden="true"
            className={cx(
              "pointer-events-none absolute -inset-x-1.5 -inset-y-0.5 -z-1 rounded-item bg-accent opacity-0",
              "transition-opacity duration-(--ui-duration-press) ease-out group-hover/substep:opacity-100",
            )}
          />
          {row}
          {/* At the row's end, as a step's is. */}
          <span className="ms-auto flex shrink-0 ps-2">
            <Chevron open={open} />
          </span>
        </button>
      ) : (
        <div className="flex items-start gap-2 text-sm/5">{row}</div>
      )}
      {(detail || note) && (
        <div
          className={cx(
            underSubstep,
            "relative min-w-0 text-caption/5",
            // The tree's line runs on past these lines to the substeps.
            hasChildren &&
              shown &&
              "before:pointer-events-none before:absolute before:start-[6.5px] before:inset-y-0 before:border-s before:border-border",
          )}
        >
          {detail && (
            <p data-slot="progress-steps-substep-detail" className="min-w-0 overflow-hidden text-muted-foreground">
              <StatusLabel labelKey={detail}>
                <span className="block truncate">{detail}</span>
              </StatusLabel>
            </p>
          )}
          {note && (
            <p
              data-slot="progress-steps-substep-note"
              className={
                step.state === "failed"
                  ? "text-danger-600 dark:text-danger-400"
                  : "text-muted-foreground"
              }
            >
              {note}
            </p>
          )}
        </div>
      )}
      {hasChildren && (
        <AnimatedHeight open={open} id={id} onClosed={onClosed}>
          <Substeps steps={children} words={words} stopped={stopped} nested />
        </AnimatedHeight>
      )}
    </li>
  );
}

// A substep 4px under the one before, joined to its parent's marker by
// the tree lines; a nested one is in by its parent's marker and gap.
const firstItem = cx(treeBranch, "pt-1");
const nestedItem = cx(treeBranch, underSubstep, "pt-1");

/**
 * A step's substeps, as a tree with StatusGroup's lines: the first level
 * sits under the step's title and hangs from the step's marker, and a
 * substep's own substeps hang from its marker, to any depth.
 */
function Substeps({
  steps,
  words,
  stopped,
  nested = false,
}: {
  steps: ProgressStep[];
  words: Words;
  stopped: boolean;
  nested?: boolean;
}) {
  return (
    <ol
      data-slot="progress-steps-substeps"
      className={nested ? substepTree : cx(underTitle, stepTree)}
    >
      {steps.map((step) => (
        <Substep
          key={step.id}
          step={step}
          words={words}
          stopped={stopped}
          className={nested ? nestedItem : firstItem}
        />
      ))}
    </ol>
  );
}

// Lines of output read left to right in any page, like code.
const outputText = "font-mono text-caption/5 text-muted-foreground";
const outputLine = "block overflow-hidden text-ellipsis whitespace-pre";

/**
 * An active step's newest three lines of output, anchored to the bottom with
 * the top one fading, as Reasoning's preview does. Each line stays on one
 * row. Hidden from screen readers: live output is never read out.
 */
function OutputTail({ text }: { text: string }) {
  const marks = useGrowthMarks(text);
  return (
    <StreamTail
      text={text}
      marks={marks}
      lineClassName={outputLine}
      className={cx(
        outputText,
        "max-h-15 [mask-image:linear-gradient(to_bottom,transparent_calc(100%_-_3.75rem),black_calc(100%_-_2.4rem))]",
      )}
    />
  );
}

// A failed step's last lines, there without opening it so the error shows.
const FAILED_LINES = 5;

function FailedOutput({ text }: { text: string }) {
  return (
    <div data-slot="progress-steps-output-tail" dir="ltr" className={outputText}>
      {tailLines(text, FAILED_LINES).map((line) => (
        <span key={line.start} className={outputLine}>
          {text.slice(line.start, line.end)}
        </span>
      ))}
    </div>
  );
}

/**
 * A step's whole output, opened: a bounded region that stays at its newest
 * line while the output grows, until the reader scrolls up, with a copy
 * button in its corner.
 */
function OutputLog({
  text,
  title,
  words,
}: {
  text: string;
  title: string;
  words: Words;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  useStickToBottom(viewport);
  const copy = useCopy(text);
  return (
    <div data-slot="progress-steps-output">
      <div className="relative rounded-panel bg-muted">
        <ScrollArea
          label={`${words.output}: ${title}`}
          maxHeight="16rem"
          viewportRef={viewport}
        >
          <pre
            dir="ltr"
            className={cx(
              outputText,
              "px-3 py-2 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
            )}
          >
            {/* Only the first lines stop short of the copy button. */}
            <span aria-hidden="true" className="float-end h-7 w-8" />
            {text}
          </pre>
        </ScrollArea>
        {/* At the right in any page, beside the output's line ends. */}
        <div
          // eslint-disable-next-line lewui/logical-direction -- beside the output's line ends, and the output is always dir="ltr"
          className="absolute top-1 right-1"
        >
          <Tooltip
            content={copy.copied ? <span aria-hidden="true">Copied</span> : "Copy"}
            open={copy.open}
          >
            <Clickable
              aria-label={words.copyOutput}
              onClick={() => void copy.copy()}
              data-slot="progress-steps-output-copy"
              className="flex size-8 items-center justify-center rounded-control text-muted-foreground data-focus:outline-2 data-focus:outline-ring data-hover:bg-accent data-hover:text-foreground *:size-4"
            >
              <Icon name={copy.copied ? "check" : "copy"} />
            </Clickable>
          </Tooltip>
        </div>
      </div>
      <span role="status" className="sr-only">
        {copy.announced}
      </span>
      <CopyFailure copy={copy} className="mt-1">
        {words.copyFailed}
      </CopyFailure>
    </div>
  );
}

function StepRow({
  step,
  words,
  stopped,
  activity,
  freshAt,
  animateIn,
  accent,
  onRetry,
  onSkip,
}: {
  step: ProgressStep;
  // A colour for the step's swatch, such as its sub-agent's.
  accent?: string;
  words: Words;
  stopped: boolean;
  // The list's activity, for this step when it is the active one without a
  // detail of its own.
  activity?: string;
  freshAt?: number;
  animateIn?: boolean;
  onRetry?: (step: ProgressStep) => void;
  onSkip?: (step: ProgressStep) => void;
}) {
  const id = useId();
  const reduce = useReducedMotion() ?? false;
  const hasSubsteps = (step.substeps?.length ?? 0) > 0;
  const output = useMemo(
    () => (step.output ? terminalText(step.output) : ""),
    [step.output],
  );
  const hasOutput = output.trim() !== "";
  const settledDetail = Boolean(step.detail && step.state !== "active");
  // The lines at the top of the opened step: its findings and earlier title.
  const hasNotes = settledDetail || Boolean(step.revisedFrom);
  const hasBody = hasSubsteps || hasOutput || hasNotes;
  // Open while the step works through its substeps; fold once it settles.
  const { open, toggle, shown, onClosed } = useStepDisclosure(step.state, hasSubsteps);

  // A wash marks a step that just arrived; a remount later (unfolding) does
  // not wash it again.
  const [washing] = useState(
    () => freshAt !== undefined && Date.now() - freshAt < WASH_MS,
  );

  const live = step.state === "active" && !stopped;
  const shownState = step.state === "active" && stopped ? "stopped" : step.state;
  const detail =
    step.state === "active" ? (step.detail ?? activity) : undefined;

  const title = (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
      {/* The swatch stays beside the title's first line; only badges wrap. */}
      <span className="flex min-w-0 items-start gap-2">
        {accent && (
          <span
            data-slot="progress-steps-accent"
            aria-hidden="true"
            className="mt-1.5 size-2 shrink-0 rounded-tag"
            style={{ backgroundColor: accent }}
          />
        )}
        <span
          className={cx(
            "min-w-0",
            "transition-[color,text-decoration-color] duration-(--ui-duration-menu) ease-out",
            titleColours[step.state],
          )}
        >
          <motion.span
            key={step.title}
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.16, ease: easeOut }}
          >
            <TextShimmer active={live}>{step.title}</TextShimmer>
          </motion.span>
          <span className="sr-only">, {words.states[shownState]}</span>
        </span>
      </span>
      {step.origin === "added" && <Badge tone="primary">{words.added}</Badge>}
      {step.revisedFrom && <Badge>{words.revised}</Badge>}
    </span>
  );

  const end = (
    <>
      {step.state === "done" && step.durationMs !== undefined && (
        <span className="mt-px shrink-0 text-caption text-muted-foreground tabular-nums">
          {formatDuration(step.durationMs)}
        </span>
      )}
      {hasBody && <Chevron open={open} />}
    </>
  );

  const rowStyle = cx(rowClasses, washing && "animate-wash");
  // The trunk to the substeps shows while they do, until they have folded away.
  const trunked = shown && hasSubsteps;
  const beside = trunked ? trunk : undefined;

  return (
    <StepItem
      data-slot="progress-steps-step"
      data-state={shownState}
      animateIn={animateIn}
    >
      {hasBody ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-current={step.state === "active" ? "step" : undefined}
          onClick={toggle}
          className={cx(rowStyle, pressableRow, trunked && rowTrunk)}
        >
          <StepMarker state={step.state} stopped={stopped} className="mt-0.5 size-4" />
          {title}
          {end}
        </button>
      ) : (
        <div
          aria-current={step.state === "active" ? "step" : undefined}
          className={rowStyle}
        >
          <StepMarker state={step.state} stopped={stopped} className="mt-0.5 size-4" />
          {title}
          {end}
        </div>
      )}
      {detail && (
        <p
          data-slot="progress-steps-detail"
          className={cx(underTitle, "-mt-0.5 pb-1 text-sm/5 text-muted-foreground", beside)}
        >
          <span className="block min-w-0 overflow-hidden">
            <StatusLabel labelKey={detail}>
              <span className="block truncate">{detail}</span>
            </StatusLabel>
          </span>
        </p>
      )}
      {hasOutput && step.state === "active" && (
        <AnimatedHeight
          open={!open}
          data-slot="progress-steps-output-live"
          aria-hidden="true"
          dir="ltr"
          className={cx(underTitle, "pb-1")}
        >
          <OutputTail text={output} />
        </AnimatedHeight>
      )}
      {hasOutput && step.state === "failed" && !open && (
        <div className={cx(underTitle, "pb-1")}>
          <FailedOutput text={output} />
        </div>
      )}
      {(step.state === "failed" || step.state === "skipped") &&
        (step.note || (step.state === "failed" && (onRetry || onSkip))) && (
          <div
            data-slot="progress-steps-note"
            className={cx(underTitle, "flex min-w-0 flex-wrap items-center gap-2 pb-1", beside)}
          >
            {step.note && (
              <p
                className={cx(
                  "min-w-0 flex-1 text-caption",
                  step.state === "failed"
                    ? "text-danger-600 dark:text-danger-400"
                    : "text-muted-foreground",
                )}
              >
                {step.note}
              </p>
            )}
            {step.state === "failed" && (onRetry || onSkip) && (
              <span className="flex shrink-0 items-center gap-1.5">
                {onSkip && (
                  <Button
                    variant="ghost"
                    aria-label={`${words.skip}: ${step.title}`}
                    onClick={() => onSkip(step)}
                    className={smallButton}
                  >
                    {words.skip}
                  </Button>
                )}
                {onRetry && (
                  <Button
                    variant="outline"
                    aria-label={`${words.retry}: ${step.title}`}
                    onClick={() => onRetry(step)}
                    className={smallButton}
                  >
                    <Icon name="refresh" />
                    {words.retry}
                  </Button>
                )}
              </span>
            )}
          </div>
        )}
      {hasBody && (
        <AnimatedHeight open={open} id={id} className="pb-2" onClosed={onClosed}>
          {hasNotes && (
            <div className={cx(underTitle, "space-y-2 pt-0.5", hasSubsteps && "pb-1", beside)}>
              {settledDetail && (
                <p className="text-sm/5 text-muted-foreground">{step.detail}</p>
              )}
              {step.revisedFrom && (
                <p className="text-caption text-muted-foreground">
                  {words.was(step.revisedFrom)}
                </p>
              )}
            </div>
          )}
          {hasSubsteps && (
            <Substeps steps={step.substeps ?? []} words={words} stopped={stopped} />
          )}
          {hasOutput && (
            <div className={cx(underTitle, hasNotes || hasSubsteps ? "pt-2" : "pt-0.5")}>
              <OutputLog text={output} title={step.title} words={words} />
            </div>
          )}
        </AnimatedHeight>
      )}
    </StepItem>
  );
}

function useAnnouncements(
  steps: ProgressStep[],
  words: Words,
  enabled: boolean,
): string {
  const [message, setMessage] = useState("");
  const previous = useRef<Map<string, ProgressStepState> | null>(null);
  const latest = useRef({ steps, words });
  latest.current = { steps, words };
  const signature = steps.map((step) => `${step.id}:${step.state}`).join("|");

  useEffect(() => {
    const { steps: current, words: text } = latest.current;
    const before = previous.current;
    previous.current = new Map(current.map((step) => [step.id, step.state]));
    if (!enabled || before === null) return;
    const total = current.length;
    const said: string[] = [];
    if (before.size === 0 && total > 0) said.push(text.planned(total));
    current.forEach((step, index) => {
      const was = before.get(step.id);
      if (was === undefined && before.size > 0 && step.origin === "added")
        said.push(text.addedStep(step.title));
      if (step.state === "active" && was !== "active")
        said.push(text.started(index + 1, total, step.title));
      if (step.state === "failed" && was !== "failed")
        said.push(text.failed(step.title));
    });
    const complete = (list: Iterable<ProgressStepState>) => {
      const states = [...list];
      return states.length > 0 && states.every(isSettled);
    };
    if (complete(current.map((step) => step.state)) && !complete(before.values()))
      said.push(text.complete);
    if (said.length > 0) setMessage(said.join(". "));
  }, [signature, enabled]);

  return message;
}

export type ProgressStepsProps = {
  /** The steps, in order. Keep each step's `id` stable across updates. */
  steps: ProgressStep[];
  /** The name above the steps. Defaults to `labels.title`. */
  title?: ReactNode;
  /**
   * What is happening now, shown under the active step when that step
   * has no `detail` of its own. `getAgentProgress` fills it from the running tool.
   */
  activity?: string;
  /** The job stopped or failed: active steps stop turning and read “stopped”. */
  stopped?: boolean;
  /**
   * Fold the finished steps at the top into one “3 steps done” row: `auto`
   * once three have finished in a list of more than six steps, `always` from
   * the first, or never.
   */
  collapseDone?: ProgressStepsCollapse;
  /** Shows Retry on a failed step. */
  onRetry?: (step: ProgressStep) => void;
  /** Shows Skip on a failed step. */
  onSkip?: (step: ProgressStep) => void;
  /**
   * A CSS colour for a step's swatch, before its title: the plan from
   * `getAgentTimeline` gives each step its sub-agent's row colour, so a
   * step points at its row.
   */
  getStepAccent?: (step: ProgressStep) => string | undefined;
  /** Announce steps starting, failing and being added in a polite live region. */
  announce?: boolean;
  labels?: ProgressStepsLabels;
  className?: string;
};

/**
 * A live checklist of a job's steps, from a deploy's stages to an agent's
 * plan: a count and progress bar, then the steps with their state (pending,
 * active, done, skipped, failed). The active step shimmers with its live
 * detail and the newest lines of its output underneath. Steps added once
 * work has started grow in with an “Added” tag and a short wash, reworded
 * steps crossfade and read “Revised”, and a step with substeps, findings or
 * output opens as a disclosure, folding itself shortly after it finishes.
 * In a long list, finished steps at the top fold into one row so the work in
 * progress stays in view. A polite region announces steps starting, failing
 * and being added, and the list completing; never the live detail or output.
 */
export function ProgressSteps({
  steps: input,
  title,
  activity,
  stopped = false,
  collapseDone = "auto",
  onRetry,
  onSkip,
  getStepAccent,
  announce = true,
  labels,
  className,
}: ProgressStepsProps) {
  const titleId = useId();
  const foldId = useId();
  const words: Words = {
    ...defaultLabels,
    ...labels,
    states: { ...stateWords, ...labels?.states },
  };
  const { steps, fresh } = useStepChanges(input);
  const total = steps.length;
  const settled = settledCount(steps);
  const message = useAnnouncements(steps, words, announce);
  const [foldOpen, setFoldOpen] = useState(false);
  // Steps there on the first render are simply there; later ones grow in.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
  }, []);

  let leading = steps.findIndex((step) => !isSettled(step.state));
  if (leading === -1) leading = total;
  const foldCount =
    collapseDone === "always"
      ? leading
      : collapseDone === "auto" &&
          total > AUTO_FOLD_LONGER_THAN &&
          leading >= AUTO_FOLD_AT
        ? leading
        : 0;
  const folded = steps.slice(0, foldCount);
  const rest = steps.slice(foldCount);
  const activityStep = steps.find(
    (step) => step.state === "active" && !step.detail,
  )?.id;

  const item = (step: ProgressStep, animateIn = mounted.current) => (
    <StepRow
      key={step.id}
      step={step}
      words={words}
      stopped={stopped}
      activity={step.id === activityStep ? activity : undefined}
      freshAt={fresh.get(step.id)}
      animateIn={animateIn}
      accent={getStepAccent?.(step)}
      onRetry={onRetry}
      onSkip={onSkip}
    />
  );

  return (
    <div data-slot="progress-steps" className={cx("min-w-0", className)}>
      <div className="flex items-baseline justify-between gap-4 px-2 text-sm/5">
        <span id={titleId} className="font-medium text-foreground">
          {title ?? words.title}
        </span>
        {total > 0 && (
          <span
            data-slot="progress-steps-count"
            aria-hidden="true"
            className="text-muted-foreground tabular-nums"
          >
            {words.progress === defaultLabels.progress ? (
              <>
                <RollingNumber value={settled} /> of {total}
              </>
            ) : (
              words.progress(settled, total)
            )}
          </span>
        )}
      </div>
      {total > 0 ? (
        <>
          <div className="mt-2 px-2">
            <Progress
              value={settled}
              max={total}
              aria-label={typeof title === "string" ? title : words.title}
              aria-valuetext={words.progress(settled, total)}
            />
          </div>
          <ol aria-labelledby={titleId} className="mt-2 space-y-0.5">
            <AnimatePresence initial={false}>
              {foldCount > 0 && (
                <StepItem
                  key="progress-steps-folded"
                  data-slot="progress-steps-folded"
                  animateIn={mounted.current}
                >
                  <button
                    type="button"
                    aria-expanded={foldOpen}
                    aria-controls={foldOpen ? foldId : undefined}
                    onClick={() => setFoldOpen((value) => !value)}
                    className={cx(rowClasses, pressableRow)}
                  >
                    <StepMarker state="done" className="mt-0.5 size-4" />
                    <span className="min-w-0 flex-1 text-muted-foreground">
                      {words.folded(foldCount)}
                    </span>
                    <Chevron open={foldOpen} />
                  </button>
                  <AnimatedHeight open={foldOpen} id={foldId}>
                    <ol aria-label={words.folded(foldCount)} className="space-y-0.5">
                      {folded.map((step) => item(step, false))}
                    </ol>
                  </AnimatedHeight>
                </StepItem>
              )}
              {rest.map((step) => item(step))}
            </AnimatePresence>
          </ol>
        </>
      ) : (
        <p className="mt-2 px-2 text-sm/5 text-muted-foreground">
          <TextShimmer active={!stopped}>{words.planning}</TextShimmer>
        </p>
      )}
      {announce && (
        <span role="status" aria-live="polite" className="sr-only">
          {message}
        </span>
      )}
    </div>
  );
}
