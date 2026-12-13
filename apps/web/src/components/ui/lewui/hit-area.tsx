// Source: ui.harlew.com
// Component: hit-area
// Version: 0.12.0

import type { ReactNode } from "react";

// An invisible square centred on its nearest positioned ancestor, at least
// 44x44px, that only exists for a pointer that isn't fine. It renders the
// children unchanged (a fragment, no wrapper element), so a flex item's
// children keep the item's own child selectors; the square is a sibling that
// catches the tap and bubbles it to the control around it.
export function HitArea({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <span
        aria-hidden="true"
        data-slot="hit-area"
        className="pointer-events-auto absolute top-1/2 left-1/2 hidden h-full w-full min-h-11 min-w-11 -translate-x-1/2 -translate-y-1/2 [@media(pointer:coarse)]:block [@media(pointer:none)]:block"
      />
    </>
  );
}
