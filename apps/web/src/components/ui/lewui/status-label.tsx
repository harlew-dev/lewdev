// Source: ui.harlew.com
// Component: status-label
// Version: 0.12.0

import {
  AnimatePresence,
  animate,
  motion,
  useReducedMotion,
  type AnimationPlaybackControls,
} from "motion/react";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { cx } from "@/lib/lewui/cx";
import { easeOut, springs } from "@/lib/lewui/transitions";

// The label being shown, found by its key: during a swap the leaving copy is
// still a child of the box.
function currentLabel(box: HTMLElement, key: string): HTMLElement | undefined {
  for (const child of Array.from(box.children)) {
    if (child instanceof HTMLElement && child.dataset.labelKey === key)
      return child;
  }
  return undefined;
}

/**
 * Swaps a label with a short crossfade: the old label leaves over ~100 ms
 * and the new one arrives from 2px below over 160 ms. Meanwhile the box
 * springs from the old label's width to the new one's, so whatever follows
 * the label (a chevron, a count) moves with it instead of jumping when the
 * old text is gone. Under reduced motion the width snaps.
 */
export function StatusLabel({
  labelKey,
  children,
  className,
}: {
  /** Changes when the text changes; the crossfade keys off it. */
  labelKey: string;
  children: ReactNode;
  className?: string;
}) {
  const reduce = useReducedMotion() ?? false;
  const boxRef = useRef<HTMLSpanElement>(null);
  const morph = useRef<{
    key?: string;
    // The label's width at rest, which the next morph starts from.
    width: number;
    controls?: AnimationPlaybackControls;
  }>({ width: 0 });

  useLayoutEffect(() => {
    const box = boxRef.current;
    const label = box && currentLabel(box, labelKey);
    if (!box || !label) return;
    const state = morph.current;

    const settle = () => {
      state.controls = undefined;
      box.style.width = "";
      box.removeAttribute("data-morphing");
    };
    // Run the box from `from` to the label's own width. The label is
    // measured with wrapping off, so it reports one line.
    const run = (from: number) => {
      box.setAttribute("data-morphing", "");
      const to = label.offsetWidth;
      state.width = to;
      state.controls?.stop();
      if (Math.abs(to - from) < 1) {
        settle();
        return;
      }
      // Pin the start before paint; auto would flash the new width.
      box.style.width = `${from}px`;
      const controls = animate(box, { width: [from, to] }, springs.follow);
      state.controls = controls;
      void controls.then(() => {
        if (state.controls === controls) settle();
      });
    };

    const previous = state.key;
    state.key = labelKey;
    if (previous !== undefined && previous !== labelKey && !reduce) {
      // Mid-morph, start from wherever the box is now.
      run(state.controls ? box.offsetWidth : state.width);
    } else {
      if (state.controls) {
        state.controls.stop();
        settle();
      }
      state.width = label.offsetWidth;
    }

    // The label can change size without a new key (a ticking counter, a
    // late font). Mid-morph, retarget; at rest, the box is auto already.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const width = label.offsetWidth;
      if (width === state.width) return;
      if (state.controls) run(box.offsetWidth);
      else state.width = width;
    });
    observer.observe(label);
    return () => observer.disconnect();
  }, [labelKey, reduce]);

  useEffect(() => {
    const state = morph.current;
    return () => state.controls?.stop();
  }, []);

  return (
    <span
      ref={boxRef}
      data-slot="status-label"
      className={cx(
        "relative inline-grid align-baseline",
        // While the width moves the text stays on one line, and clips at the
        // box edge instead of running into what follows.
        "data-morphing:overflow-x-clip data-morphing:whitespace-nowrap",
        className,
      )}
    >
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={labelKey}
          data-label-key={labelKey}
          initial={reduce ? false : { opacity: 0, y: 2 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{
            opacity: 0,
            transition: { duration: reduce ? 0 : 0.1, ease: easeOut },
          }}
          transition={{
            duration: reduce ? 0 : 0.16,
            ease: easeOut,
          }}
          // Start-aligned, so the label keeps its own width in a box that is
          // briefly wider or narrower than it.
          className="col-start-1 row-start-1 justify-self-start"
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
