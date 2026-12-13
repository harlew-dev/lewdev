// Source: ui.harlew.com
// Component: text-shimmer
// Version: 0.12.0

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "@/lib/lewui/cx";

// Share of each cycle spent sweeping; the rest is a pause with the band
// parked past the end. Matches the 72% stop in `ui-shimmer-pause`.
const SWEEP_SHARE = 0.72;

// How long a settling label keeps its gradient. The fill resolves over
// 360ms; a little longer lets that transition finish before the band goes.
const SETTLE_MS = 420;

const gradientClasses = [
  // A 45% copy of the inherited text colour with a full-strength band in the
  // middle. The 35% and 65% stops give the band soft edges, and the 300%
  // size keeps it narrow; the gradient is clipped to the glyphs.
  "bg-[linear-gradient(90deg,color-mix(in_oklab,currentColor_45%,transparent)_0%,color-mix(in_oklab,currentColor_45%,transparent)_35%,currentColor_50%,color-mix(in_oklab,currentColor_45%,transparent)_65%,color-mix(in_oklab,currentColor_45%,transparent)_100%)]",
  "bg-[length:300%_100%] bg-clip-text",
  "animate-shimmer-pause rtl:[animation-direction:reverse]",
  // Settling fades the glyph fill in rather than cutting it, and a colour
  // change made at the same moment (foreground to muted) rides along.
  "transition-[color,-webkit-text-fill-color] duration-360 ease-out",
  // A still, solid label for anyone who asks for reduced motion or uses
  // forced colours. The gradient and the transparent fill both come off.
  "motion-reduce:animate-none motion-reduce:bg-none motion-reduce:[-webkit-text-fill-color:currentColor]",
  "forced-colors:bg-none forced-colors:[-webkit-text-fill-color:currentColor]",
].join(" ");

export type TextShimmerTag = "span" | "p" | "div" | "h2" | "h3" | "h4";

/**
 * A short status line, such as “Thinking…”, with a soft band of light
 * sweeping across the words while work is ongoing, then resting for a beat.
 * The animation is pure CSS and the text inherits its font and colour, so it
 * sits in a heading, a paragraph or a button label unchanged. With
 * `active={false}` the band fades out into plain text; under reduced motion
 * the label is still. The sweep pauses while the line is off screen.
 */
export function TextShimmer({
  children,
  as: Tag = "span",
  duration = 1.75,
  active = true,
  className,
}: {
  children: ReactNode;
  // The element to render. A status line is usually a span or a paragraph.
  as?: TextShimmerTag;
  // Seconds for one sweep across the text. A pause of about a third of
  // that follows each sweep.
  duration?: number;
  // Sweep while work is ongoing. Turn it off to let the label settle.
  active?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  // Turning off keeps the gradient for a moment while the fill resolves.
  // A label that starts inactive is plain text from the first paint.
  const [settling, setSettling] = useState(false);
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    setSettling(!active);
  }
  useEffect(() => {
    if (!settling) return;
    const timer = window.setTimeout(() => setSettling(false), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [settling]);

  const shimmering = active || settling;

  // A long chat holds many status lines; only the ones on screen animate.
  useEffect(() => {
    const node = ref.current;
    if (!node || !shimmering || typeof IntersectionObserver === "undefined")
      return;
    const observer = new IntersectionObserver(([entry]) => {
      node.style.animationPlayState = entry?.isIntersecting ? "" : "paused";
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      node.style.animationPlayState = "";
    };
  }, [shimmering]);

  const cycle = Math.round((duration / SWEEP_SHARE) * 1000);
  return (
    <Tag
      // The tags share HTMLElement; the union of their ref types does not.
      ref={ref as never}
      data-slot="text-shimmer"
      data-state={active ? "active" : settling ? "settling" : "idle"}
      aria-busy={active || undefined}
      style={shimmering ? { animationDuration: `${cycle}ms` } : undefined}
      className={cx(
        "inline-block max-w-full",
        shimmering && gradientClasses,
        active
          ? "[-webkit-text-fill-color:transparent]"
          : settling && "[-webkit-text-fill-color:currentColor]",
        className,
      )}
    >
      {children}
    </Tag>
  );
}
