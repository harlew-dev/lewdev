// Source: ui.harlew.com
// Component: step-changes
// Version: 0.12.0

// What ProgressSteps works out from its steps: how many have settled, and
// which were added or reworded since work started. The AI entry's
// getAgentProgress counts settled steps the same way.
import { useRef } from "react";
import type { ProgressStep } from "@/components/ui/progress-steps";

/** Steps that count towards progress: done or skipped. */
export function settledCount(steps: readonly ProgressStep[]): number {
  return steps.filter((step) => step.state === "done" || step.state === "skipped")
    .length;
}

type StepMemory = {
  // Titles by id, as last seen.
  titles: Map<string, string>;
  // Once a step has left pending, later steps count as added.
  locked: boolean;
  added: Set<string>;
  revised: Map<string, string>;
  // When each step was added while this view was mounted, for a one-off
  // highlight.
  fresh: Map<string, number>;
};

/**
 * Remembers the steps across updates and marks what changed: a step that
 * first appears once work has started becomes `origin: "added"`, and a step
 * whose title changes keeps its earlier one as `revisedFrom`. Steps that
 * arrive while every step is still pending are the initial list, so a list
 * that streams in one step at a time is not all “added”. Marks the data
 * already carries win. Also returns when each step was added while mounted.
 */
export function useStepChanges(steps: readonly ProgressStep[]): {
  steps: ProgressStep[];
  fresh: ReadonlyMap<string, number>;
} {
  const memory = useRef<StepMemory | null>(null);
  const mounting = memory.current === null;
  memory.current ??= {
    titles: new Map(),
    locked: false,
    added: new Set(),
    revised: new Map(),
    fresh: new Map(),
  };
  const state = memory.current;

  // Steps that share none with the ones before are a new job, not an
  // edit: start over, so none of them read as added or revised.
  if (
    steps.length > 0 &&
    state.titles.size > 0 &&
    !steps.some((step) => state.titles.has(step.id))
  ) {
    state.titles.clear();
    state.locked = false;
    state.added.clear();
    state.revised.clear();
    state.fresh.clear();
  }

  for (const step of steps) {
    const known = state.titles.get(step.id);
    if (known === undefined) {
      if (state.locked && !mounting) {
        state.added.add(step.id);
        state.fresh.set(step.id, Date.now());
      }
    } else if (known !== step.title && !state.revised.has(step.id)) {
      state.revised.set(step.id, known);
    }
    state.titles.set(step.id, step.title);
  }
  if (steps.some((step) => step.state !== "pending")) state.locked = true;

  return {
    steps: steps.map((step) => {
      const added = step.origin === undefined && state.added.has(step.id);
      const revisedFrom = step.revisedFrom ?? state.revised.get(step.id);
      if (!added && revisedFrom === step.revisedFrom) return step;
      return {
        ...step,
        ...(added ? { origin: "added" as const } : {}),
        ...(revisedFrom !== undefined && revisedFrom !== step.title
          ? { revisedFrom }
          : {}),
      };
    }),
    fresh: state.fresh,
  };
}
