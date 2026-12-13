// Source: ui.harlew.com
// Component: layout-parts
// Version: 0.12.0

import type { ReactNode } from "react";
import { cx } from "@/lib/lewui/cx";
import { pageContentPadding } from "@/components/ui/page-content";

// The first focusable element of every layout: hidden above the viewport
// until focused, then a floating control that jumps to main.
export function SkipLink() {
  return (
    <a
      href="#main"
      className={cx(
        "fixed top-2 start-2 z-(--ui-z-progress) -translate-y-20",
        // A border, not a ring, so the edge stays even at a fractional zoom;
        // the padding is a pixel less to keep the size.
        "rounded-control border border-border bg-background px-2.75 py-1.75 text-sm font-medium text-foreground",
        "shadow-control",
        "transition-[translate] duration-(--ui-duration-press) ease-out",
        "focus:translate-y-0",
      )}
    >
      Skip to content
    </a>
  );
}

// One end of the inset page card's frame, from lg up. The window scrolls the
// page, so the card itself runs past the screen; this strip sticks to the top
// (or bottom) of the viewport and redraws the gutter, the card's rounded
// corners, its border and its shadow over the content scrolling beneath, so
// the whole card always reads as a panel inside the screen. Its middle stays
// clear, and it takes no clicks. At rest it lies exactly over the card's own
// edge, so nothing moves before the page scrolls.
//
// It stands in for the main area's 8px gutter: it is 8px plus the panel
// radius tall and overlaps the card by the radius. The card is 1px proud of
// its slot (see PageCard), so the drawn edge starts 1px into the gutter. The
// border is the card's foreground/5 (dark /10) laid over the background as
// one opaque colour, so where it covers the card's own border the two don't
// add up to a darker line.
export function PageCardEdge({ side }: { side: "top" | "bottom" }) {
  const top = side === "top";
  return (
    <div
      aria-hidden
      data-slot="page-card-edge"
      data-side={side}
      className={cx(
        "pointer-events-none relative z-10 -mx-2 hidden shrink-0 overflow-clip lg:block",
        "h-[calc(0.5rem+var(--ui-radius-panel))]",
        top
          ? "sticky top-0 -mb-[var(--ui-radius-panel)]"
          : "sticky bottom-0 -mt-[var(--ui-radius-panel)]",
      )}
    >
      <div
        className={cx(
          "absolute inset-x-[calc(0.5rem-1px)] h-[calc(2*var(--ui-radius-panel)+2px)] rounded-panel border",
          "border-[color-mix(in_srgb,var(--foreground)_5%,var(--background))]",
          "dark:border-[color-mix(in_srgb,var(--foreground)_10%,var(--background))]",
          top ? "top-[calc(0.5rem-1px)]" : "bottom-[calc(0.5rem-1px)]",
        )}
        // The card's shadow, then a spread of the gutter colour wide enough
        // to fill the strip around the corners.
        style={{
          boxShadow: "var(--ui-shadow-surface), 0 0 0 1rem var(--sidebar)",
        }}
      />
    </div>
  );
}

// The inset page card shared by SidebarLayout and StackedLayout: plain and
// full-bleed on phones, an inset panel from lg up, framed by PageCardEdge
// above and below so its corners stay on screen while the window scrolls.
// `children` are centred at a readable maximum width.
export function PageCard({
  className,
  children,
  padded = true,
}: {
  className?: string;
  children: ReactNode;
  padded?: boolean;
}) {
  return (
    <>
      <PageCardEdge side="top" />
      <div
        data-slot="page-card"
        className={cx(
          "flex min-h-0 flex-1 flex-col",
          "lg:isolate lg:rounded-panel lg:bg-background lg:shadow-surface",
          // A 1px border rather than a ring, so the edge stays even at a
          // fractional zoom. The card reaches 1px past its slot on each side
          // to hold it, so the border sits where a ring would and the content
          // keeps its place, padded or not.
          "lg:-m-px lg:border lg:border-foreground/5 lg:dark:border-foreground/10",
          padded ? pageContentPadding : "min-w-0 lg:overflow-clip",
          className,
        )}
      >
        {padded ? (
          <div className="mx-auto w-full min-w-0 max-w-6xl flex-1">{children}</div>
        ) : children}
      </div>
      <PageCardEdge side="bottom" />
    </>
  );
}
