// Source: ui.harlew.com
// Component: choice-marks
// Version: 0.12.0

// The marks of a choice: Checkbox's box and RadioGroup's circle, shared with
// the AI Questionnaire's option rows so a tick looks the same everywhere.
// Each expects a `group` row around it for the hover edge, and
// `data-checked` on itself (Base UI sets it on its own parts).

export const checkboxBoxClasses = [
  "relative mt-0.75 flex size-4.5 shrink-0 items-center justify-center rounded-selector border sm:mt-1 sm:size-4",
  "border-foreground/15 bg-background shadow-control dark:bg-foreground/5",
  "[@media(hover:hover)]:group-hover:border-foreground/30",
  "data-checked:border-primary data-checked:bg-primary dark:data-checked:border-foreground/10 dark:data-checked:bg-primary",
  "data-indeterminate:border-primary data-indeterminate:bg-primary dark:data-indeterminate:border-foreground/10 dark:data-indeterminate:bg-primary",
  "data-invalid:border-danger-500 data-checked:data-invalid:border-danger-500",
  "focus-visible:focus-ring",
  "forced-colors:data-checked:border-[Highlight] forced-colors:data-checked:bg-[Highlight]",
  // A 44px hit area on coarse pointers; the label row already carries the
  // text, this carries the box.
  "before:absolute before:top-1/2 before:left-1/2 before:hidden before:size-11 before:-translate-x-1/2 before:-translate-y-1/2 before:content-[''] [@media(pointer:coarse)]:before:block",
].join(" ");

/** The tick drawn in a checked box, on a 14px grid. */
export const checkPath = "M3 8l3 3 5-7.5";

export const radioCircleClasses = [
  "relative mt-0.75 flex size-4.5 shrink-0 items-center justify-center rounded-full border sm:mt-1 sm:size-4",
  "border-foreground/15 bg-background shadow-control group-hover:border-foreground/30",
  "dark:bg-foreground/5",
  "data-checked:border-primary data-checked:bg-primary dark:data-checked:border-foreground/10 dark:data-checked:bg-primary",
  "transition-[background-color,border-color,scale] duration-(--ui-duration-press) ease-out",
  "motion-safe:group-active:scale-90 group-data-disabled:scale-100",
  "focus-visible:focus-ring",
].join(" ");
