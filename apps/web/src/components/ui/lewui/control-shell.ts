// Source: ui.harlew.com
// Component: control-shell
// Version: 0.12.0

import { cx } from "@/lib/lewui/cx";

// The bordered control shared by Input, Textarea, Select and Combobox. It is
// a single box: the element inside it carries no border of its own, so focus,
// hover and disabled state always cover the whole control.
export const controlShellClasses = cx(
  "relative flex w-full items-center",
  "min-h-11 rounded-control border border-input bg-background shadow-control",
  "text-field leading-6 text-foreground",
  "sm:min-h-9 sm:[@media(pointer:coarse)]:min-h-11 dark:bg-foreground/5 dark:shadow-none",
  "transition-[border-color,background-color,box-shadow] duration-(--ui-duration-press) ease-out",
  "[@media(hover:hover)]:hover:border-foreground/20",
  "data-popup-open:border-foreground/20",
  "focus-within:ring-2 focus-within:ring-ring focus-within:ring-inset",
  "data-invalid:border-danger-500 dark:data-invalid:border-danger-600",
  "data-invalid:[@media(hover:hover)]:hover:border-danger-500 dark:data-invalid:[@media(hover:hover)]:hover:border-danger-600",
  "data-disabled:opacity-50 data-disabled:shadow-none",
  "data-disabled:bg-foreground/5 dark:data-disabled:bg-foreground/2.5",
  "data-disabled:border-foreground/20 dark:data-disabled:border-foreground/15",
  "data-disabled:[@media(hover:hover)]:hover:border-foreground/20 dark:data-disabled:[@media(hover:hover)]:hover:border-foreground/15",
  "forced-colors:text-[CanvasText]",
);

// The popup panel shared by Select, Combobox and Menu. Its edge is a 1px
// border rather than a ring, so it stays even at a fractional zoom; the
// padding is a pixel less, keeping the rows 4px from the outer edge.
export const popupClasses = cx(
  "z-(--ui-z-popover) p-0.75",
  "rounded-container bg-popover text-foreground shadow-overlay backdrop-blur-(--ui-popover-blur) backdrop-saturate-180",
  "border border-border outline-hidden",
  "overscroll-contain",
);

// One option or menu row. It is deliberately a flex row; the select and
// combobox add their check gutter inside it.
export const optionClasses = cx(
  "relative isolate flex w-full items-center gap-x-2",
  "rounded-item ps-2 pe-3.5 py-[calc(10px*var(--ui-density))] text-field leading-6",
  "sm:ps-1.5 sm:pe-3 sm:py-[calc(6px*var(--ui-density))]",
  "sm:[@media(pointer:coarse)]:min-h-11",
  "cursor-default select-none outline-hidden",
  "data-highlighted:text-accent-foreground",
  "data-disabled:opacity-50",
  "*:data-[slot=icon]:text-muted-foreground",
  "data-highlighted:*:data-[slot=icon]:text-accent-foreground",
  "forced-colors:text-[CanvasText]",
);

// The check gutter a Select option always reserves, before its label.
export const checkColumnClasses =
  "relative flex size-5 shrink-0 items-center justify-center sm:size-4";

// The select glyph at the inline end of a control.
export const chevronClasses =
  "pointer-events-none absolute inset-y-0 end-control-2 flex items-center text-muted-foreground forced-colors:text-[CanvasText]";

// The panel's scrolling area: at most min(320px, the viewport less 32px), with
// a 4px scroll padding so a highlighted row clears the edge.
export const listClasses =
  "max-h-[min(20rem,calc(100dvh-2rem))] scroll-py-1 overflow-y-auto overscroll-contain";
