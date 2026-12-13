// Source: ui.harlew.com
// Component: tree-branch
// Version: 0.12.0

// The tree lines StatusGroup and ProgressSteps' substeps draw between a
// parent's mark and its children's. Every child draws an elbow
// from the top of its row to its mark; all but the last carry the line on
// past it to the next sibling. The sizes are variables the list sets, from
// the parent mark's geometry:
//
// --tree-x: the parent mark's centre, from the child's start edge.
// --tree-elbow: from the top of the child's row to its mark's centre.
// --tree-reach: from the line to just before the child's mark.
// --tree-first: how far the first child's lines start below the parent's row.

/** Classes for each child's item: put them with its start padding and top gap. */
export const treeBranch = [
  "relative",
  // The elbow: down to the child's mark, then across to just before it.
  "before:pointer-events-none before:absolute before:start-(--tree-x) before:top-0 before:h-(--tree-elbow) before:w-(--tree-reach) before:border-s before:border-b before:border-border before:rounded-es-selector",
  // The line on to the next sibling.
  "after:pointer-events-none after:absolute after:start-(--tree-x) after:top-0 after:bottom-0 after:border-s after:border-border last:after:hidden",
  "first:before:top-(--tree-first) first:before:h-[calc(var(--tree-elbow)_-_var(--tree-first))] first:after:top-(--tree-first)",
].join(" ");

/**
 * The variables for StatusGroup's tree: a 20px ring in a 20px row, children
 * 28px in (`ps-7`) and 8px apart (`pt-2`).
 */
export const statusTree =
  "[--tree-x:9.5px] [--tree-reach:14.5px] [--tree-elbow:calc(var(--spacing)*4.5)] [--tree-first:calc(var(--spacing)*0.5)]";

/**
 * The variables for a step's substeps, on a list 34px in (`ps-8.5`, under
 * the step's title): the trunk comes down from the step's 16px marker,
 * centred 16px in, so the line sits 18.5px before each substep's start, and the
 * substeps keep their place under the title, 4px apart (`pt-1`).
 */
export const stepTree =
  "[--tree-x:-18.5px] [--tree-reach:16.5px] [--tree-elbow:calc(var(--spacing)*3.5)] [--tree-first:0px]";

/**
 * The variables for nested substeps: a 14px marker 3px down a 20px row,
 * children 22px in (`ps-5.5`) and 4px apart (`pt-1`). The marker's ring sits
 * inside its box, so the elbow stops 2px before the box.
 */
export const substepTree =
  "[--tree-x:6.5px] [--tree-reach:13.5px] [--tree-elbow:calc(var(--spacing)*3.5)] [--tree-first:0px]";
