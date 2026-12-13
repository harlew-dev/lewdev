// Source: ui.harlew.com
// Component: animate-height
// Version: 0.12.0

import { animate, type AnimationPlaybackControls } from "motion/react";
import { easeOut, springs } from "@/lib/lewui/transitions";

// What a box remembers between height runs: where it is heading, the run in
// flight (so a new one can replace it) and whether motion is reduced.
export type HeightRun = {
  // The height the box is at or heading to.
  height: number;
  controls?: AnimationPlaybackControls;
  reduce: boolean;
};

export type AnimateHeightOptions = {
  // Fade in alongside the height, or out (which also pins the end height).
  fade?: "in" | "out";
  // Keep the box at `to`, clipped, when the run ends, instead of handing it
  // back to `auto`. On by default for a fade out.
  pin?: boolean;
  // The height's motion. Defaults to `springs.follow`.
  transition?: object;
  // Called once the run ends (at once under reduced motion). Not called for
  // a run that a later one replaced.
  done?: () => void;
};

/**
 * Runs a box's height from where it is to `to`, clipped while it moves, then
 * hands it back to `auto` (or keeps it at `to` with `pin`). A new run on the
 * same `state` replaces the last one from its current value, so reversing
 * mid-way never jumps. Under reduced motion the change is instant.
 */
export function animateHeight(
  box: HTMLElement,
  state: HeightRun,
  to: number,
  { fade, pin = fade === "out", transition = springs.follow, done }: AnimateHeightOptions = {},
) {
  const from = box.offsetHeight;
  state.height = to;
  state.controls?.stop();
  state.controls = undefined;
  const leaving = fade === "out";
  if (state.reduce || (from === to && !fade)) {
    box.style.height = pin ? `${to}px` : "";
    box.style.overflow = pin ? "hidden" : "";
    box.style.opacity = leaving ? "0" : "";
    done?.();
    return;
  }
  // Pin the start before paint, so `auto` never flashes the end state.
  box.style.height = `${from}px`;
  box.style.overflow = "hidden";
  // A reversed fade starts from wherever the last one left off.
  const opacityFrom =
    box.style.opacity === ""
      ? fade === "in"
        ? 0
        : 1
      : Number(box.style.opacity);
  const controls = animate(
    box,
    fade
      ? { height: [from, to], opacity: [opacityFrom, fade === "in" ? 1 : 0] }
      : { height: [from, to] },
    {
      ...transition,
      // The fade matches the label crossfade: quick out, a touch slower in.
      opacity: {
        type: "tween",
        duration: leaving ? 0.1 : 0.16,
        ease: easeOut,
      },
    },
  );
  state.controls = controls;
  void controls.then(() => {
    if (state.controls !== controls) return;
    state.controls = undefined;
    if (!pin) {
      box.style.height = "";
      box.style.overflow = "";
    }
    done?.();
  });
}
