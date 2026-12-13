// Source: ui.harlew.com
// Component: use-clamp
// Version: 0.12.0

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { animateHeight, type HeightRun } from "@/lib/lewui/animate-height";
import { springs } from "@/lib/lewui/transitions";

export type UseClampOptions = {
  // Whether the content is open (shown in full).
  expanded: boolean;
  // Whether motion is reduced: the height changes at once.
  reduce: boolean;
  // Measures again when this changes (the clamp's line count).
  lines: number;
  // Whether the content needs the clamp, given the clamp's height in px.
  // By default, any overflow past the clamp does.
  overflows?: (clamp: number) => boolean;
};

/**
 * The clamp behind ExpandableText and CodeBlock's `clamp`: a box held to a
 * probe's height while collapsed, that animates to its full height and back.
 *
 * - `box` is the element that is clamped and moves. The component clamps it
 *   with CSS while `clamped` (so the clamp follows width and font changes)
 *   and masks it while `masked`.
 * - `inner` holds everything the box shows when open; its height is the
 *   full height.
 * - `probe` is exactly as tall as the clamp. Without a probe nothing clamps.
 *
 * Opening and closing animate the height on `springs.panel` (instant under
 * reduced motion); a change mid-way turns back from the current height.
 */
export function useClamp({ expanded, reduce, lines, overflows }: UseClampOptions) {
  const [overflowing, setOverflowing] = useState(false);
  // The open state the box last came to rest in, and whether it is moving.
  // The clamp changes only once a move ends, so the start height can be
  // read before anything lifts.
  const [settled, setSettled] = useState(expanded);
  const [moving, setMoving] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const run = useRef<HeightRun>({ height: 0, reduce });
  const lastExpanded = useRef(expanded);
  const overflowsRef = useRef(overflows);

  useLayoutEffect(() => {
    run.current.reduce = reduce;
    overflowsRef.current = overflows;
  });

  // Whether the content overflows the probe, kept current as either resizes.
  useLayoutEffect(() => {
    const probeNode = probe.current;
    const innerNode = inner.current;
    if (!probeNode || !innerNode) {
      setOverflowing(false);
      return;
    }
    const measure = () => {
      const clamp = probeNode.getBoundingClientRect().height;
      const check = overflowsRef.current;
      setOverflowing(
        check
          ? check(clamp)
          : innerNode.getBoundingClientRect().height > clamp + 1,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(probeNode);
    observer.observe(innerNode);
    return () => observer.disconnect();
  }, [lines]);

  // Move whenever the open state changes. A change mid-way turns back from
  // the current height.
  useLayoutEffect(() => {
    if (lastExpanded.current === expanded) return;
    lastExpanded.current = expanded;
    const node = box.current;
    const innerNode = inner.current;
    const probeNode = probe.current;
    if (!node || !innerNode || !probeNode || !overflowing) {
      setSettled(expanded);
      return;
    }
    const full = innerNode.getBoundingClientRect().height;
    const clamp = Math.min(probeNode.getBoundingClientRect().height, full);
    // Pin where the box is now before the clamp lifts.
    node.style.height = `${node.offsetHeight}px`;
    node.style.overflow = "hidden";
    setMoving(true);
    animateHeight(node, run.current, expanded ? full : clamp, {
      pin: !expanded,
      transition: springs.panel,
      done: () => {
        setMoving(false);
        setSettled(expanded);
      },
    });
  }, [expanded, overflowing]);

  const clamped = overflowing && !settled && !moving;

  // Once the clamp is back on, the pinned height can go.
  useLayoutEffect(() => {
    const node = box.current;
    if (!clamped || !node) return;
    node.style.height = "";
    node.style.overflow = "";
  }, [clamped]);

  useEffect(() => {
    const state = run.current;
    return () => state.controls?.stop();
  }, []);

  return {
    box,
    inner,
    probe,
    overflowing,
    clamped,
    // The fade shows while closed, and from the moment a close starts.
    masked: overflowing && !expanded,
  };
}

/** Closing from far down would leave the reader below the content: bring
 * the start of `node` back into view when it has scrolled above the top. */
export function revealStart(node: HTMLElement | null, reduce: boolean) {
  if (!node || node.getBoundingClientRect().top >= 0) return;
  node.scrollIntoView?.({ block: "start", behavior: reduce ? "auto" : "smooth" });
}
