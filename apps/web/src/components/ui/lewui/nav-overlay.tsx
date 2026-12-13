// Source: ui.harlew.com
// Component: nav-overlay
// Version: 0.12.0

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useDirection } from "@base-ui/react/direction-provider";
import { motion, useReducedMotion } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import {
  easeOut,
  navIndicatorTransition,
  useMotionTransition,
} from "@/lib/lewui/transitions";

// How a nav marks its current item: a line (the Navbar's underline, the
// Sidebar's edge bar, the SideNav's bar on its rule) or the hover tint
// resting on it.
export type NavIndicator = "line" | "highlight";

// The current item in highlight mode, in forced-colours mode: the tint is
// hidden there, so the item takes an inset outline in the system's Highlight.
export const currentHighlightForcedColors =
  "forced-colors:data-current:outline-2 forced-colors:data-current:-outline-offset-2 forced-colors:data-current:outline-[Highlight]";

// A box measured from the element's own edges, in the coordinate space of the
// nav surface that draws the highlight.
export type NavBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  // How far each edge of the box is hidden by the scroll area holding its
  // item, as clip-path inset lengths. Set by a bar that sits in a scrolling
  // list (the Sidebar's), so the bar is cut off where its item is.
  clip?: { top: number; right: number; bottom: number; left: number };
};

export type NavBarBox = (
  container: HTMLElement,
  item: HTMLElement,
) => NavBox | null;

function sameBox(a: NavBox | null, b: NavBox | null) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.x === b.x &&
      a.y === b.y &&
      a.width === b.width &&
      a.height === b.height &&
      a.clip?.top === b.clip?.top &&
      a.clip?.right === b.clip?.right &&
      a.clip?.bottom === b.clip?.bottom &&
      a.clip?.left === b.clip?.left)
  );
}

// The lengths of a ScrollArea's top and bottom fades, which grow with the
// content scrolled past each edge up to 1.5rem (24px; see ScrollArea). Base
// UI writes the distances inline on the viewport.
function fadeLengths(viewport: HTMLElement) {
  const length = (edge: "start" | "end") => {
    const overflow = parseFloat(
      viewport.style.getPropertyValue(`--scroll-area-overflow-y-${edge}`),
    );
    return Number.isFinite(overflow) ? Math.min(overflow, 24) : 0;
  };
  return { start: length("start"), end: length("end") };
}

// How much of `box` (in the surface's coordinates) lies outside the scroll
// area that holds `item`, edge by edge. The visible band stops halfway into
// each edge fade, so a bar goes as its item fades rather than standing out
// beside a faded item. Zero on every edge when the item is not in a scroll
// area, so a bar moving between a scrolling list and the sidebar's header or
// footer always has a clip to animate between.
function scrollClip(
  container: HTMLElement,
  item: HTMLElement,
  box: NavBox,
): NonNullable<NavBox["clip"]> {
  const viewport = item.closest<HTMLElement>(
    "[data-slot=scroll-area-viewport]",
  );
  if (!viewport || !container.contains(viewport))
    return { top: 0, right: 0, bottom: 0, left: 0 };
  const outer = container.getBoundingClientRect();
  const view = viewport.getBoundingClientRect();
  const fades = fadeLengths(viewport);
  const top = view.top - outer.top + fades.start / 2;
  const bottom = view.bottom - outer.top - fades.end / 2;
  const left = view.left - outer.left;
  return {
    top: Math.max(0, top - box.y),
    right: Math.max(0, box.x + box.width - (left + view.width)),
    bottom: Math.max(0, box.y + box.height - bottom),
    left: Math.max(0, left - box.x),
  };
}

// The item's own box, relative to the surface.
export function itemBox(
  container: HTMLElement,
  item: HTMLElement,
): NavBox | null {
  const outer = container.getBoundingClientRect();
  const inner = item.getBoundingClientRect();
  return {
    x: inner.left - outer.left,
    y: inner.top - outer.top,
    width: inner.width,
    height: inner.height,
  };
}

// The current-page bar in a Sidebar: 2px wide, inset 8px from the item's top
// and bottom, 16px before the item's inline start (on the sidebar's edge).
// It is clipped to the scrolling list its item is in, so a scrolled-away
// item's bar never shows over the sidebar's header or footer.
export const sidebarBarBox: NavBarBox = (container, item) => {
  const outer = container.getBoundingClientRect();
  const inner = item.getBoundingClientRect();
  const rtl =
    typeof window !== "undefined" &&
    window.getComputedStyle(container).direction === "rtl";
  const box = {
    x: rtl
      ? inner.right - outer.left + 14
      : inner.left - outer.left - 16,
    y: inner.top - outer.top + 8,
    width: 2,
    height: Math.max(0, inner.height - 16),
  };
  return { ...box, clip: scrollClip(container, item, box) };
};

// The current-page bar in a Navbar group: 2px tall, inset 8px from the item's
// inline edges, 10px below the item (on the navbar's bottom edge).
export const navbarBarBox: NavBarBox = (container, item) => {
  const outer = container.getBoundingClientRect();
  const inner = item.getBoundingClientRect();
  return {
    x: inner.left - outer.left + 8,
    y: inner.bottom - outer.top + 10,
    width: Math.max(0, inner.width - 16),
    height: 2,
  };
};

// The item whose menu or panel is open: Base UI marks a trigger with
// data-popup-open while its popup is open.
const openItemSelector = "[data-nav-item][data-popup-open]";

// Hover highlight and current-page bar for one nav surface. The boxes are
// measured from the items (not layout animations), so a page scroll or the
// scroll reset on navigation cannot throw off where a bar slides from. The
// surface listens for its own internal scrolls and resizes.
//
// While an item's popup is open, the highlight holds on that item, as a
// button keeps its hover look while its menu is open; the pointer is
// still followed underneath, and takes over again when the popup closes.
//
// With the "highlight" indicator there is no bar: the highlight rests on the
// current item whenever no item is open or hovered, so it slides to the
// hovered item and back again as the pointer comes and goes.
//
// With nowhere to rest, the highlight fades out where it was when the
// pointer leaves, and stays there unseen: the next item hovered takes it with
// a slide from the last one, as a move straight between two items does.
export function useNavSurface<T extends HTMLElement>(
  bar: NavBarBox,
  indicator: NavIndicator = "line",
) {
  const containerRef = useRef<T>(null);
  const [current, setCurrent] = useState<NavBox | null>(null);
  const [rest, setRest] = useState<NavBox | null>(null);
  const [held, setHeld] = useState<NavBox | null>(null);
  const [hovered, setHovered] = useState<{
    element: HTMLElement;
    box: NavBox;
  } | null>(null);
  // Whether the pointer is on `hovered`; when not, `hovered` is the last
  // item it was on, where the hidden highlight waits.
  const [pointing, setPointing] = useState(false);
  // True while the surface is scrolling: the boxes then follow their items
  // at once, rather than sliding after them.
  const [instant, setInstant] = useState(false);

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const currentItem = container.querySelector<HTMLElement>("[data-current]");
    const line = indicator === "line";
    const next = currentItem && line ? bar(container, currentItem) : null;
    setCurrent((previous) => (sameBox(previous, next) ? previous : next));
    const resting =
      currentItem && !line ? itemBox(container, currentItem) : null;
    setRest((previous) => (sameBox(previous, resting) ? previous : resting));
    const openItem = container.querySelector<HTMLElement>(openItemSelector);
    const open = openItem ? itemBox(container, openItem) : null;
    setHeld((previous) => (sameBox(previous, open) ? previous : open));
    setHovered((previous) => {
      if (!previous) return previous;
      if (!previous.element.isConnected) return null;
      const box = itemBox(container, previous.element);
      return box && sameBox(previous.box, box)
        ? previous
        : box
          ? { element: previous.element, box }
          : null;
    });
  }, [bar, indicator]);

  // Re-measure after every render: the current page or the items may have
  // changed. Reading the direction re-renders this when <html dir> changes,
  // so the bar and highlight move to the new start side.
  useDirection();
  useLayoutEffect(() => {
    measure();
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(container);
    // An item's popup opening or closing changes only that item's
    // attributes, not this surface's render.
    const popups =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(measure);
    popups?.observe(container, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-popup-open"],
    });
    let settle = 0;
    function onScroll() {
      setInstant(true);
      window.clearTimeout(settle);
      settle = window.setTimeout(() => setInstant(false), 150);
      measure();
    }
    container.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      popups?.disconnect();
      window.clearTimeout(settle);
      container.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  function hover(element: HTMLElement | null) {
    const container = containerRef.current;
    if (!element || !container) {
      setPointing(false);
      return;
    }
    const box = itemBox(container, element);
    setHovered(box ? { element, box } : null);
    setPointing(!!box);
  }

  const shown = held ?? (pointing ? hovered?.box : null) ?? rest;
  return {
    containerRef,
    current,
    hover: shown ?? hovered?.box ?? null,
    hoverVisible: shown !== null,
    // Whether the highlight rests on a current item (the "highlight"
    // indicator, with a current item to rest on).
    resting: rest !== null,
    // Whether the boxes are following a scroll (NavOverlay's `instant`).
    instant,
    setHovered: hover,
  };
}

// The decorative layers shared by Sidebar and Navbar. Both are aria-hidden and
// sit behind the items; forced-colours mode hides the hover tint and lets the
// system's own colours show the current item (with the "highlight"
// indicator, the item's own outline: currentHighlightForcedColors). Each sits at the surface's top
// left and moves by its box's x and y, which are physical offsets from that
// corner in a right-to-left page too (sidebarBarBox puts the bar on the
// inline-start side itself), so the left-0 stays.
export function NavOverlay({
  current,
  hover,
  hoverVisible = true,
  indicatorClassName = "",
  highlightClassName = "bg-foreground/5",
  instant = false,
}: {
  current: NavBox | null;
  hover: NavBox | null;
  // False while the highlight waits, faded out, on the last item hovered.
  hoverVisible?: boolean;
  indicatorClassName?: string;
  highlightClassName?: string;
  // Move the boxes at once instead of sliding, while the surface scrolls.
  instant?: boolean;
}) {
  const reduce = useReducedMotion() ?? false;
  const transition = useMotionTransition(navIndicatorTransition);
  // Under reduced motion the element is re-keyed per position, so it fades in
  // where it belongs instead of sliding there.
  const boxKey = (box: NavBox) =>
    reduce ? `${box.x}:${box.y}:${box.width}:${box.height}` : undefined;
  const motionProps = (box: NavBox, visible = true) => ({
    initial: reduce && !instant ? { opacity: 0 } : (false as const),
    animate: {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      opacity: visible ? 1 : 0,
      ...(box.clip && {
        clipPath: `inset(${box.clip.top}px ${box.clip.right}px ${box.clip.bottom}px ${box.clip.left}px)`,
      }),
    },
    transition: instant
      ? { duration: 0 }
      : reduce
        ? { duration: 0.15, ease: easeOut }
        : transition,
  });
  return (
    <div
      aria-hidden="true"
      data-slot="nav-surface"
      className="pointer-events-none absolute inset-0 -z-10"
    >
      {hover && (
        <motion.span
          key={boxKey(hover)}
          aria-hidden="true"
          data-slot="nav-highlight"
          data-hidden={hoverVisible ? undefined : ""}
          {...motionProps(hover, hoverVisible)}
          className={cx(
            // eslint-disable-next-line lewui/logical-direction -- the origin for x, which is measured from the surface's left edge in either direction
            "absolute top-0 left-0 rounded-item forced-colors:hidden",
            highlightClassName,
          )}
        />
      )}
      {current && (
        <motion.span
          key={boxKey(current)}
          aria-hidden="true"
          data-slot="nav-indicator"
          {...motionProps(current)}
          className={cx(
            // eslint-disable-next-line lewui/logical-direction -- the origin for x, as the highlight's
            "absolute top-0 left-0 rounded-full bg-foreground forced-colors:bg-[Highlight]",
            indicatorClassName,
          )}
        />
      )}
    </div>
  );
}
