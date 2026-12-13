// Source: ui.harlew.com
// Component: step-marker
// Version: 0.12.0

// The glyphs a step or a status shows for its state, and the step marker
// ProgressSteps draws. StatusMark shares the glyphs.
import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { easeOut, springs, useMotionPreset } from "@/lib/lewui/transitions";
import type { ProgressStepState } from "@/components/ui/progress-steps";

/**
 * A check that draws itself once when it mounts after the first render (a
 * live step finishing); one already there on mount (history) shows whole.
 */
export function DrawnCheck({ draw = true }: { draw?: boolean }) {
  const reduce = useReducedMotion() ?? false;
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <motion.path
        d="M5.25 10.5 8.5 13.75l6.25-7"
        initial={reduce || !draw ? false : { pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.22, ease: easeOut }}
      />
    </svg>
  );
}

export function Cross() {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
    >
      <path d="m6.5 6.5 7 7m0-7-7 7" />
    </svg>
  );
}

export function Square() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
      <rect x="6.5" y="6.5" width="7" height="7" rx="1" />
    </svg>
  );
}

export function Dash() {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
    >
      <path d="M6.5 10h7" />
    </svg>
  );
}

/** Swaps a glyph with a quick scale and fade on `springs.press`. */
export function Swap({ id, children }: { id: string; children: ReactNode }) {
  const reduce = useReducedMotion() ?? false;
  const transition = useMotionPreset(springs.press);
  return (
    <AnimatePresence initial={false}>
      <motion.span
        key={id}
        initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
        transition={transition}
        className="absolute inset-0 grid place-items-center *:size-full"
      >
        {children}
      </motion.span>
    </AnimatePresence>
  );
}

const stepColours: Record<ProgressStepState | "stopped", string> = {
  pending: "text-muted-foreground",
  active: "text-foreground",
  done: "text-success-600 dark:text-success-400",
  skipped: "text-muted-foreground",
  failed: "text-danger-600 dark:text-danger-400",
  stopped: "text-muted-foreground",
};

/**
 * A progress step's marker: a hollow ring while pending, a turning arc while
 * active, a drawn check when done, a dash when skipped, a cross when it
 * failed, and a square when the job stopped during it.
 */
export function StepMarker({
  state,
  stopped = false,
  className,
}: {
  state: ProgressStepState;
  stopped?: boolean;
  className?: string;
}) {
  const shown = stopped && state === "active" ? "stopped" : state;
  let glyph: ReactNode;
  switch (shown) {
    case "pending":
      glyph = (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5}>
          <circle cx="10" cy="10" r="7" opacity={0.6} />
        </svg>
      );
      break;
    case "active":
      glyph = (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.75}>
          <circle cx="10" cy="10" r="7" opacity={0.2} />
          <path
            d="M10 3a7 7 0 0 1 7 7"
            strokeLinecap="round"
            className="origin-center animate-spin [transform-box:view-box]"
          />
        </svg>
      );
      break;
    case "done":
      glyph = <DrawnCheck />;
      break;
    case "skipped":
      glyph = <Dash />;
      break;
    case "failed":
      glyph = <Cross />;
      break;
    default:
      glyph = <Square />;
  }
  return (
    <span
      data-slot="progress-steps-marker"
      data-state={shown}
      aria-hidden="true"
      className={cx("relative inline-block shrink-0", stepColours[shown], className)}
    >
      <Swap id={shown}>{glyph}</Swap>
    </span>
  );
}
