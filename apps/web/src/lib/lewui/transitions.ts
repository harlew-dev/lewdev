// Source: ui.harlew.com
// Component: transitions
// Version: 0.12.0

import { useReducedMotion } from "motion/react";

// Shared class strings for Base UI popups. Base UI keeps a popup mounted
// until its exit transition ends and marks the two ends with
// `data-starting-style` (entering) and `data-ending-style` (leaving), so a
// popup transitions between them in CSS.

// A popup panel (menu, select, tooltip): one strong ease-out, a small
// scale from the trigger's origin, and 4px of travel away from the trigger
// on the side it opened. Menus enter from 0.96 and tooltips override to
// 0.97; both exit to 0.99, shorter than the enter.
export const popoverPanel = [
  "origin-(--transform-origin)",
  "transition-[opacity,scale,translate]",
  "ease-out",
  "duration-(--ui-duration-menu)",
  "data-starting-style:scale-[0.96] data-starting-style:opacity-0",
  "data-ending-style:scale-[0.99] data-ending-style:opacity-0",
  "data-ending-style:duration-(--ui-duration-menu-exit)",
  "data-[side=top]:data-starting-style:[translate:0_var(--ui-popup-travel)]",
  "data-[side=bottom]:data-starting-style:[translate:0_calc(var(--ui-popup-travel)*-1)]",
  "data-[side=left]:data-starting-style:[translate:var(--ui-popup-travel)_0]",
  "data-[side=right]:data-starting-style:[translate:calc(var(--ui-popup-travel)*-1)_0]",
].join(" ");

// How long a popup takes to close, for work that must wait for it (a menu
// item opening a dialog once focus is back on the menu's button).
export const popoverExit = 150;

// The one curve for enter, exit and state changes. Loops use `linear`.
export const easeOut = [0.2, 0, 0, 1] as const;

// Springs for script-driven motion only. CSS transitions stay on their
// durations and `easeOut`: a spring's overshoot cannot be expressed in a
// transition without writing a cubic-bezier by hand, and these are tuned
// with Motion's `visualDuration` so they land when the eye expects.
export const springs = {
  // A press, a button settling, a small toggle: quick and barely elastic.
  press: { type: "spring", visualDuration: 0.25, bounce: 0.1 },
  // A panel or bar changing size: smooth, no overshoot.
  panel: { type: "spring", visualDuration: 0.4, bounce: 0 },
  // A highlight sliding between items, or shared layout: a little life.
  morph: { type: "spring", visualDuration: 0.4, bounce: 0.15 },
  // A size that follows streamed content (a label's width, a panel's
  // height). Shorter than `panel`, because a stream retargets it every few
  // frames and a slow spring would trail behind.
  follow: { type: "spring", visualDuration: 0.26, bounce: 0 },
} as const;

// Delays between items in a JS-driven stagger, in seconds.
export const stagger = {
  items: 0.035,
  chars: 0.016,
  // Rows revealed by an open (a tool group, a submenu): quick enough that a
  // long list still lands together.
  rows: 0.02,
} as const;

// The short, opacity-only motion used when someone asks for reduced motion:
// a state change still resolves as a cross-fade, never as movement.
const reducedMotionTween = {
  type: "tween",
  duration: 0.15,
  ease: easeOut,
} as const;

/**
 * A Motion transition for JS animation. The named presets above are for
 * movement; under `prefers-reduced-motion` this becomes a short opacity tween
 * instead, so a caller can keep the same transition prop.
 */
export function useMotionPreset<T extends object>(
  preset: T,
): T | typeof reducedMotionTween {
  const reduce = useReducedMotion();
  return reduce ? reducedMotionTween : preset;
}

// A 150ms tween for a sliding highlight: no spring, no bounce.
export const highlightTransition = {
  type: "tween",
  duration: 0.15,
  ease: easeOut,
} as const;

// Sidebar and navbar indicators move a little slower than a menu highlight:
// ~200ms, same curve, so a cross-group move reads as one glide.
export const navIndicatorTransition = {
  type: "tween",
  duration: 0.2,
  ease: easeOut,
} as const;

/**
 * A Motion transition that becomes instant under `prefers-reduced-motion`,
 * for movement that has no CSS equivalent (a layout highlight). CSS motion
 * is handled globally in base.css.
 */
export function useMotionTransition<T extends object>(
  transition: T,
): T | { duration: 0 } {
  const reduce = useReducedMotion();
  return reduce ? { duration: 0 } : transition;
}
