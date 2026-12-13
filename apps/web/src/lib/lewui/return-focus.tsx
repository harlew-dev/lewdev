// Source: ui.harlew.com
// Component: return-focus
// Version: 0.12.0

import { useEffect, useRef } from "react";
// Rendered inside an overlay's content (dialog, menu): when BaseUI removes it
// after its exit transition and focus lock, focus goes back to `opener`, the
// element focused when the overlay opened. BaseUI's own returnFocus loses it,
// and focus lands on the page's first link ("Skip to content") instead.
//
// The return is scheduled on unmount and cancelled if the component mounts
// again straight away: React StrictMode (and remounts on HMR) run an extra
// unmount/mount on open, which would otherwise pull focus out of the overlay
// back to the opener while it is still open.
export function ReturnFocus({ opener }: { opener: HTMLElement | null }) {
  const pending = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.clearTimeout(pending.current);
    return () => {
      pending.current = window.setTimeout(() => {
        if (opener?.isConnected) opener.focus();
      });
    };
  }, [opener]);
  return null;
}
// The element that has focus now, e.g. an overlay's trigger as it opens.
export function focusedElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
}
