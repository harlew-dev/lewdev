// Source: ui.harlew.com
// Component: scroll-area
// Version: 0.12.0

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import { cx } from "@/lib/lewui/cx";

// The fades follow Base UI's overflow-edge distances: each one is zero while
// there is nothing beyond that edge, then grows with the content hidden past
// it up to a short, fixed length. A mask fades the content itself, so it
// works on any surface colour.
const fadeClasses =
  "[mask-image:linear-gradient(to_bottom,transparent,black_min(var(--scroll-area-overflow-y-start),1.5rem),black_calc(100%_-_min(var(--scroll-area-overflow-y-end),1.5rem)),transparent)]";

const viewportClasses = [
  "min-h-0 flex-1 outline-none",
  "focus-visible:focus-ring focus-visible:-outline-offset-2",
  "[-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
  fadeClasses,
].join(" ");

const scrollbarClasses = [
  "z-1 w-2.5 p-0.5",
  "opacity-0 transition-opacity duration-(--ui-duration-press) ease-out",
  "group-hover:opacity-100 data-hovering:opacity-100 data-scrolling:opacity-100",
].join(" ");

const thumbClasses = [
  "relative w-full rounded-full bg-foreground/25",
  "transition-[background-color] duration-(--ui-duration-press) ease-out",
  "hover:bg-foreground/45 dark:bg-foreground/30 dark:hover:bg-foreground/50",
].join(" ");

export type ScrollAreaProps = {
  children: ReactNode;
  // Names the scrollable region for screen readers; it is focusable so the
  // keyboard can scroll it with the arrow and page keys.
  label?: string;
  // Lets a vertical area grow with its content up to this height.
  maxHeight?: CSSProperties["maxHeight"];
  // The scrolling element, for `useStickToBottom` or your own scroll logic.
  viewportRef?: Ref<HTMLDivElement>;
  className?: string;
  viewportClassName?: string;
};

/**
 * A native scroll container with thin overlay scrollbars and top and bottom
 * fades that appear only when there is content to scroll to. Scrolling stays
 * native, so keyboard, touch momentum and scroll snap behave as the platform
 * expects.
 */
export function ScrollArea({
  children,
  label,
  maxHeight,
  viewportRef,
  className,
  viewportClassName,
}: ScrollAreaProps) {
  return (
    <BaseScrollArea.Root
      data-slot="scroll-area"
      overflowEdgeThreshold={1}
      className={cx(
        "group relative flex min-h-0 flex-col overflow-hidden",
        className,
      )}
    >
      <BaseScrollArea.Viewport
        ref={viewportRef}
        data-slot="scroll-area-viewport"
        role={label ? "region" : undefined}
        aria-label={label}
        tabIndex={0}
        style={{ maxHeight, overflowX: "hidden", overflowY: "auto" }}
        className={cx(viewportClasses, viewportClassName)}
      >
        {children}
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar
        data-slot="scroll-area-scrollbar"
        orientation="vertical"
        className={scrollbarClasses}
      >
        <BaseScrollArea.Thumb
          data-slot="scroll-area-thumb"
          className={thumbClasses}
        />
      </BaseScrollArea.Scrollbar>
    </BaseScrollArea.Root>
  );
}

const bottomThreshold = 4;

// The share of the remaining distance a smooth follow covers each frame.
// About 16 frames reach the bottom, so a new line glides in rather than
// jumping, and a fast stream still keeps up.
const followRate = 0.25;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
  );
}

export type StickToBottomOptions = {
  /**
   * Glide to new content instead of jumping to it: while pinned, each frame
   * covers a quarter of the distance left and the last pixel snaps. Only the
   * reader's own scroll (wheel, touch, keys, the scrollbar) releases the pin.
   * Reduced motion jumps.
   */
  smooth?: boolean;
};

/**
 * Keeps a scroll container pinned to its bottom while content is added, until
 * the reader scrolls up. `isAtBottom` drives a “Jump to latest” button, and
 * `scrollToBottom` returns to the live edge (smoothly, unless reduced motion
 * is on).
 */
export function useStickToBottom(
  ref: RefObject<HTMLElement | null>,
  { smooth = false }: StickToBottomOptions = {},
): {
  isAtBottom: boolean;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
} {
  const [isAtBottom, setIsAtBottom] = useState(true);
  const pinned = useRef(true);
  // Starts the smooth follow from `scrollToBottom`; set by the effect.
  const follow = useRef<(() => void) | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    const atBottom = () =>
      node.scrollHeight - node.scrollTop - node.clientHeight <= bottomThreshold;
    const overflows = () =>
      node.scrollHeight - node.clientHeight > bottomThreshold;

    const setPinned = (next: boolean) => {
      pinned.current = next;
      setIsAtBottom((previous) => (previous === next ? previous : next));
    };

    // Where the view should be if only this hook moved it. A smooth follow
    // trails the bottom on purpose, so being short of it says nothing; moving
    // up from here is the reader's doing.
    let expectedTop = node.scrollTop;
    let frame = 0;

    const snap = () => {
      node.scrollTop = node.scrollHeight;
      expectedTop = node.scrollTop;
    };

    const step = () => {
      frame = 0;
      if (!pinned.current) return;
      const target = node.scrollHeight - node.clientHeight;
      const distance = target - node.scrollTop;
      if (Math.abs(distance) <= 1) {
        snap();
        return;
      }
      // At least a pixel a frame, so rounding never stalls the glide.
      const move = Math.sign(distance) * Math.max(Math.abs(distance) * followRate, 1);
      node.scrollTop += move;
      expectedTop = node.scrollTop;
      frame = requestAnimationFrame(step);
    };

    const glide = () => {
      if (
        prefersReducedMotion() ||
        typeof requestAnimationFrame === "undefined"
      ) {
        snap();
        return;
      }
      if (!frame) frame = requestAnimationFrame(step);
    };

    const stick = () => {
      if (!pinned.current) return;
      if (smooth) glide();
      else node.scrollTop = node.scrollHeight;
    };

    const update = () => {
      if (!smooth) {
        setPinned(atBottom());
        return;
      }
      const top = node.scrollTop;
      if (atBottom()) setPinned(true);
      else if (top < expectedTop - 1) setPinned(false);
      expectedTop = top;
    };

    // Intent to read back, caught before the scroll it causes, so the next
    // frame of a glide does not pull the view down again.
    const release = () => {
      if (overflows()) setPinned(false);
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) release();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "ArrowUp" ||
        event.key === "PageUp" ||
        event.key === "Home" ||
        (event.key === " " && event.shiftKey)
      )
        release();
    };

    // A live list opens at its newest line; from then on, growing content
    // keeps it there until the reader scrolls away.
    pinned.current = true;
    snap();
    update();
    node.addEventListener("scroll", update, { passive: true });
    if (smooth) {
      node.addEventListener("wheel", onWheel, { passive: true });
      node.addEventListener("keydown", onKeyDown);
    }
    follow.current = smooth ? glide : null;

    // Content can grow by changing its own size or by gaining children, so
    // watch the viewport and each child, and re-observe when the list changes.
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => stick());
    const observeChildren = () => {
      if (!resize) return;
      resize.disconnect();
      resize.observe(node);
      for (const child of Array.from(node.children)) resize.observe(child);
    };
    observeChildren();
    const mutation =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            observeChildren();
            stick();
          });
    mutation?.observe(node, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    // Content that already overflows should start at its live edge.
    if (pinned.current) snap();

    return () => {
      node.removeEventListener("scroll", update);
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("keydown", onKeyDown);
      if (frame) cancelAnimationFrame(frame);
      follow.current = null;
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, [ref, smooth]);

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = "smooth") => {
      const node = ref.current;
      if (!node) return;
      const reduce = prefersReducedMotion();
      pinned.current = true;
      setIsAtBottom(true);
      // A smooth list returns on its own glide, which also keeps up with
      // content that arrives on the way down.
      if (smooth && behavior === "smooth" && !reduce && follow.current) {
        follow.current();
        return;
      }
      if (typeof node.scrollTo === "function") {
        node.scrollTo({
          top: node.scrollHeight,
          behavior: reduce ? "auto" : behavior,
        });
      } else {
        node.scrollTop = node.scrollHeight;
      }
    },
    [ref, smooth],
  );

  return { isAtBottom, scrollToBottom };
}
