// Source: ui.harlew.com
// Component: row-click
// Version: 0.12.0

// A click on a row that toggles it (StatusGroup's head, a Timeline row)
// leaves alone anything interactive inside the row, which handles the click
// itself.
import type { MouseEvent } from "react";

const interactive = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  "[contenteditable='true']",
  "[contenteditable='']",
  "[tabindex]:not([tabindex='-1'])",
  "[role='button']",
  "[role='link']",
  "[role='menuitem']",
  "[role='menuitemcheckbox']",
  "[role='menuitemradio']",
  "[role='checkbox']",
  "[role='switch']",
  "[role='tab']",
  "[role='option']",
].join(", ");

/** Whether a click on `event.currentTarget` is the row's own, to toggle it. */
export function isRowClick(event: MouseEvent<HTMLElement>): boolean {
  const row = event.currentTarget;
  const target = event.target;
  // A click from a portal (a menu the label opened) bubbles here too.
  if (event.defaultPrevented || !(target instanceof Element) || !row.contains(target)) return false;
  const hit = target.closest(interactive);
  if (hit && row.contains(hit)) return false;
  // Selecting the label's text isn't a click.
  if (window.getSelection()?.type === "Range") return false;
  return true;
}
