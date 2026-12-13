// Source: ui.harlew.com
// Component: toast
// Version: 0.12.0

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Toast } from "@base-ui/react/toast";
import { animate, motion, useReducedMotion } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { useInteractive } from "@/lib/lewui/interactive";
import { easeOut, springs, useMotionPreset } from "@/lib/lewui/transitions";
import { Button } from "@/components/ui/button";
import {
  DismissButton,
  messageVariants,
  type MessageVariant,
} from "@/components/ui/feedback";
import { Spinner } from "@/components/ui/spinner";
import { Icon } from "@/components/ui/icon";

// A toast's optional action, such as Undo. Return false to keep the toast
// open: the handler can update it in place with `toast.update`.
export type ToastAction = {
  label: ReactNode;
  onClick: (id: string) => void | false;
};
export type ToastOptions = {
  // Milliseconds before the toast hides itself; Infinity keeps it until
  // it's dismissed.
  duration?: number;
  action?: ToastAction;
};
export type ToastPromiseOptions<T> = {
  loading: ReactNode;
  success: ReactNode | ((value: T) => ReactNode);
  error: ReactNode | ((error: unknown) => ReactNode);
  // How long the success or error stays; the loading toast waits for it.
  duration?: number;
};
export type ToastUpdateOptions = {
  message?: ReactNode;
  variant?: "success" | "error";
  action?: ToastAction;
  duration?: number;
};
const defaultDuration = 5000;
// Toasts report finished actions; warnings and information stay inline.
type ToastVariant = Extract<MessageVariant, "success" | "error"> | "loading";
type ToastData = {
  variant: ToastVariant;
  message: ReactNode;
  action?: ToastAction;
};
// The one manager `toast` calls and the Toaster listens to.
const manager = Toast.createToastManager();
const toTimeout = (duration = defaultDuration) =>
  Number.isFinite(duration) ? duration : 0;
// Where toasts appear: across the bottom on phones, in the bottom end corner
// from sm (bottom right, or bottom left in a right-to-left page).
// They stack with the newest in front, the older ones peeking out behind it;
// hovering or focusing the stack fans it out and pauses the timers.
const viewportClasses =
  "fixed start-4 end-4 bottom-4 z-(--ui-z-toast) sm:start-auto sm:end-6 sm:bottom-6 sm:w-84";
// One toast. The stack's position, scale and height come from the variables
// Base UI sets on each toast (`--toast-index`, `--toast-offset-y`…).
const rootClasses = [
  "[--gap:0.75rem] [--peek:0.75rem] [--scale:calc(max(0,1-(var(--toast-index)*0.1)))] [--shrink:calc(1-var(--scale))] [--height:var(--toast-frontmost-height,var(--toast-folded-height,var(--toast-height)))] [--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))]",
  "absolute end-0 bottom-0 start-auto z-[calc(1000-var(--toast-index))] h-(--height) w-full origin-bottom select-none",
  "[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))]",
  // A 1px border rather than a ring, so the edge stays even at a fractional
  // zoom; the message's padding is a pixel less to keep the toast's size.
  "rounded-container border border-border bg-card shadow-overlay forced-colors:outline",
  "transition-[transform,translate,opacity,height] duration-(--ui-duration-toast) ease-out data-ending-style:duration-(--ui-duration-toast-exit)",
  // The gap between toasts belongs to the stack, so the pointer doesn't leave it.
  "after:absolute after:top-full after:start-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
  "data-starting-style:[transform:translateY(0.75rem)]",
  "data-ending-style:opacity-0 [&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(0.5rem)]",
  "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
  "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
  "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
  "data-limited:opacity-0",
].join(" ");
// Expanded mode is a normal vertical list. Only the current page and its
// sub-stack render; the rest stay mounted (for their live-region text and
// their timers) but are hidden and inert.
const expandedRootClasses = [
  "relative w-full h-auto select-none",
  "rounded-container border border-border bg-card shadow-overlay forced-colors:outline",
  "transition-[opacity,height] duration-(--ui-duration-toast) ease-out data-ending-style:duration-(--ui-duration-toast-exit)",
  "data-ending-style:opacity-0 [&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(0.5rem)]",
  "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
  "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))]",
  "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))]",
  "data-limited:opacity-0",
].join(" ");
function ToastMessage({
  variant,
  expanded,
  action,
  onDismiss,
  children,
}: {
  variant: ToastVariant;
  expanded: boolean;
  action?: { label: ReactNode; onClick: () => void };
  onDismiss: () => void;
  children: ReactNode;
}) {
  const loading = variant === "loading";
  const meta = loading
    ? { icon: null, role: "status", iconColor: "" }
    : messageVariants[variant as Exclude<ToastVariant, "loading">];
  return (
    <Toast.Content
      data-stack-expanded={expanded ? "" : undefined}
      className={cx(
        "overflow-hidden transition-opacity duration-(--ui-duration-menu) ease-out data-behind:opacity-0 data-expanded:opacity-100",
        "data-behind:data-stack-expanded:opacity-100 data-stack-expanded:opacity-100",
      )}
    >
      <div
        role={meta.role}
        className={cx(
          "flex items-center gap-3 py-2.75 ps-3.75 pe-1.75 text-sm/6 text-foreground",
          "*:data-[slot=icon]:size-5 *:data-[slot=icon]:shrink-0",
          meta.iconColor,
        )}
      >
        {loading ? (
          <Spinner size={20} className="shrink-0 text-muted-foreground" />
        ) : (
          <Icon name={meta.icon!} size={20} />
        )}
        <span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
        {action && (
          <Toast.Action
            render={<Button variant="ghost" className="h-8 min-h-0 px-2" />}
            onClick={action.onClick}
          >
            {action.label}
          </Toast.Action>
        )}
        <DismissButton onClick={onDismiss} />
      </div>
    </Toast.Content>
  );
}
function SubStack({
  count,
  direction,
  onOpen,
  transition,
}: {
  count: number;
  direction: "before" | "after";
  onOpen: () => void;
  transition: Parameters<typeof motion.button>[0]["transition"];
}) {
  const interactive = useInteractive<HTMLButtonElement>({});
  return (
    <motion.button
      {...interactive}
      layout
      transition={transition}
      type="button"
      data-slot="toast-substack"
      data-direction={direction}
      onClick={onOpen}
      className={cx(
        "group relative flex w-full cursor-pointer flex-col text-start",
        "outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        "transition-[scale] duration-(--ui-duration-press) ease-out",
        "motion-safe:active:scale-(--ui-press-scale)",
      )}
    >
      {/* Two folded card edges behind the front one. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-2 -top-1.5 h-3 rounded-t-container border border-b-0 border-border bg-card/70"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-1 -top-0.5 h-3 rounded-t-container border border-b-0 border-border bg-card"
      />
      <span
        className={cx(
          "relative isolate flex w-full items-center gap-3 rounded-container px-3.75 py-2.75",
          "border border-border bg-card text-sm/6 text-foreground shadow-overlay",
        )}
      >
        {/* A tint over the card, so the translucent accent never lets the page
            behind the stack show through. */}
        <span
          aria-hidden="true"
          className={cx(
            "pointer-events-none absolute inset-0 -z-10 rounded-[calc(var(--ui-radius-container)-1px)] bg-accent opacity-0",
            "transition-opacity duration-(--ui-duration-press) ease-out",
            "group-data-hover:opacity-100 group-data-active:opacity-100 group-active:opacity-100",
          )}
        />
        <span
          aria-hidden="true"
          className="relative grid size-5 shrink-0 place-items-center"
        >
          <span className="absolute h-1 w-4 -translate-y-1.5 rounded-full bg-foreground/20" />
          <span className="absolute h-1 w-4 rounded-full bg-foreground/30" />
          <span className="absolute h-1 w-4 translate-y-1.5 rounded-full bg-foreground/50" />
        </span>
        <span className="flex-1">
          {count} {direction === "before" ? "earlier" : "more"} notification
          {count === 1 ? "" : "s"}
        </span>
        <Icon
          name={direction === "before" ? "chevron-up" : "chevron-down"}
          className="size-5 shrink-0 text-muted-foreground"
        />
      </span>
    </motion.button>
  );
}
function ToastList({
  expanded,
  folding,
  perGroup,
  onEmpty,
}: {
  expanded: boolean;
  folding: ReadonlyMap<string, DOMRect> | undefined;
  perGroup: number;
  onEmpty: () => void;
}) {
  const { toasts, close } = Toast.useToastManager();
  const onEmptyRef = useRef(onEmpty);
  onEmptyRef.current = onEmpty;
  useEffect(() => {
    if (toasts.length === 0) onEmptyRef.current();
  }, [toasts.length]);
  const [page, setPage] = useState(0);
  const [paging, setPaging] = useState(false);
  const previousLength = useRef(toasts.length);
  const refs = useRef(new Map<string, HTMLDivElement>());
  const pendingFocus = useRef<string | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const navDirection = useRef<-1 | 1 | 0>(0);
  // The page each visible toast belongs to, so a toast that is leaving still
  // has somewhere to finish its exit animation.
  const shownPages = useRef(new Map<string, number>());
  const reduceMotion = useReducedMotion();
  const transition = useMotionPreset(springs.panel);
  const pageSize = Math.max(1, perGroup - 1);
  // The manager keeps newest first. Ending toasts stay in that list until their
  // exit finishes, but they no longer count towards pages or sub-stacks.
  const activeToasts = toasts.filter(
    (item) => item.transitionStatus !== "ending",
  );
  // Once a queue has needed paging, it keeps paging even if hidden toasts
  // expire and it falls back to `perGroup` or fewer. A queue that never needed
  // paging still shows every toast.
  const paged = paging || activeToasts.length > perGroup;
  const showAll = !paged;
  const pageCount = Math.max(
    1,
    Math.ceil(activeToasts.length / pageSize),
    // Keep the current page mounted while one of its toasts is still leaving.
    toasts.reduce(
      (count, item) =>
        item.transitionStatus === "ending" && shownPages.current.has(item.id)
          ? Math.max(count, (shownPages.current.get(item.id) ?? 0) + 1)
          : count,
      0,
    ),
  );
  const safePage = Math.min(page, pageCount - 1);
  const pageStart = showAll ? 0 : safePage * pageSize;
  const pageToasts = showAll
    ? activeToasts
    : activeToasts.slice(pageStart, pageStart + pageSize);
  const currentPage = showAll ? 0 : safePage;
  const visibleIds = new Set(pageToasts.map((item) => item.id));
  // A toast that is leaving keeps its page, but only if it was actually shown
  // there. Hidden ending toasts stay hidden, even when paging resets.
  if (expanded) {
    for (const item of toasts) {
      if (
        item.transitionStatus === "ending" &&
        shownPages.current.get(item.id) === currentPage
      ) {
        visibleIds.add(item.id);
      }
    }
  }
  // Older pages live above the newest one; newer pages live below it.
  const beforeCount =
    expanded && !showAll
      ? Math.max(0, activeToasts.length - pageStart - pageSize)
      : 0;
  const afterCount =
    expanded && !showAll
      ? Math.min(activeToasts.length, pageStart)
      : 0;
  // The folded stack keeps the same three cards, whatever the queue length.
  const collapsedCount = Math.min(
    toasts.length,
    Math.max(2, perGroup - 1),
  );
  const collapsedIds = new Set(
    toasts.slice(0, collapsedCount).map((item) => item.id),
  );
  // Render oldest first in the DOM in both modes, so reading and tab order
  // match the expanded list and keyed roots never move when the stack toggles.
  const orderedToasts = [...toasts].reverse();

  useEffect(() => {
    if (expanded) return;
    setPage(0);
    setPaging(activeToasts.length > perGroup);
    pendingFocus.current = null;
    shownPages.current.clear();
  }, [expanded, activeToasts.length, perGroup]);

  useEffect(() => {
    if (activeToasts.length > perGroup) setPaging(true);
    // Wait for the exit to finish before ending the paging session, so toasts
    // that all expire while an older page is open can still animate out there.
    else if (toasts.length === 0) {
      setPaging(false);
      setPage(0);
    }
  }, [activeToasts.length, toasts.length, perGroup]);

  // A new toast arrives at the front, so show the newest page again; otherwise
  // it would be hidden inside an older page and never announced.
  useEffect(() => {
    if (toasts.length > previousLength.current) setPage(0);
    previousLength.current = toasts.length;
  }, [toasts.length]);

  useEffect(() => {
    if (!expanded) return;
    const next = new Map<string, number>();
    for (const item of toasts) {
      if (item.transitionStatus === "ending") {
        const shown = shownPages.current.get(item.id);
        if (shown !== undefined) next.set(item.id, shown);
      } else if (visibleIds.has(item.id)) {
        next.set(item.id, currentPage);
      }
    }
    shownPages.current = next;
  }, [expanded, currentPage, toasts]);

  useEffect(() => {
    if (!expanded || !pendingFocus.current) return;
    const node = refs.current.get(pendingFocus.current);
    if (!node) return;
    pendingFocus.current = null;
    node.focus();
  }, [expanded, page, toasts.length]);

  const go = (delta: -1 | 1) => {
    const target = Math.max(0, Math.min(pageCount - 1, safePage + delta));
    if (target === safePage) return;
    const first = activeToasts[showAll ? 0 : target * pageSize]?.id;
    if (first) pendingFocus.current = first;
    // Earlier pages sit above, so arriving from one slides down; newer pages
    // sit below, so arriving from one slides up.
    navDirection.current = delta > 0 ? -1 : 1;
    setPage(target);
  };

  // Slide the new page in from the direction it came from. The wrapper keeps
  // this transform off Toast.Root, whose swipe and exit styles own theirs.
  useLayoutEffect(() => {
    const direction = navDirection.current;
    navDirection.current = 0;
    const node = pageRef.current;
    if (!expanded || !direction || !node) return;
    const controls = animate(
      node,
      reduceMotion
        ? { opacity: [0.6, 1] }
        : { y: [direction * 12, 0] },
      { duration: reduceMotion ? 0.15 : 0.22, ease: easeOut },
    );
    // Stopping keeps the last frame as inline styles. Leaving the stack or
    // switching reduced motion mid-slide should not leave the page faded or
    // offset, so put the wrapper back to its resting state.
    return () => {
      controls.stop();
      node.style.removeProperty("opacity");
      node.style.removeProperty("transform");
    };
  }, [expanded, reduceMotion, safePage]);

  return (
    <motion.div
      layout={expanded}
      transition={transition}
      className={
        expanded
          ? "-m-2 max-h-[calc(100dvh-1rem)] overflow-x-clip overflow-y-auto p-2"
          : undefined
      }
    >
      {/* The clip container keeps swipe and exit transforms out of the
          scroller's height, while the padding leaves room for the cards'
          shadows, focus rings and folded top edges. */}
      <div
        className={
          expanded ? "-m-2 flex flex-col gap-2 overflow-clip p-2" : undefined
        }
      >
        {beforeCount > 0 && (
          <SubStack
            count={beforeCount}
            direction="before"
            onOpen={() => go(1)}
            transition={transition}
          />
        )}
        {/* One stable wrapper, so paging never remounts the Toast.Roots. */}
        <div
          ref={pageRef}
          data-slot="toast-page"
          className={expanded ? "flex flex-col gap-2" : undefined}
        >
          {orderedToasts.map((item) => {
            const { variant, message, action } = item.data as ToastData;
            const shownVariant = item.type === "loading" ? "loading" : variant;
            const visible = expanded
              ? visibleIds.has(item.id)
              : collapsedIds.has(item.id);
            const hidden = !visible;
            const outgoing = hidden ? folding?.get(item.id) : undefined;
            return (
              <div
                key={item.id}
                data-slot="toast-card"
                data-toast-id={item.id}
                data-folding={outgoing ? "" : undefined}
                inert={outgoing ? true : undefined}
                className={cx(
                  "origin-top-left",
                  outgoing ? "pointer-events-none fixed" : "relative",
                  hidden && !outgoing && "hidden",
                )}
                style={outgoing && {
                  left: outgoing.left,
                  top: outgoing.top,
                  width: outgoing.width,
                }}
              >
                <Toast.Root
                  ref={(node) => {
                    if (node) refs.current.set(item.id, node);
                    else refs.current.delete(item.id);
                  }}
                  toast={item}
                  data-slot="toast"
                  data-stack-hidden={hidden ? "" : undefined}
                  swipeDirection={["down", "left", "right"]}
                  data-stack-expanded={expanded ? "" : undefined}
                  tabIndex={hidden ? -1 : 0}
                  aria-hidden={hidden || undefined}
                  // Base UI makes each toast a dialog; the message inside already
                  // has its own status or alert role, and a dialog would also answer
                  // a search for the page's real ones.
                  role="presentation"
                  className={cx(
                    expanded || outgoing ? expandedRootClasses : rootClasses,
                    // The wrapper projects returning cards from the old page.
                    // Their roots must already be at their folded dimensions.
                    folding && visible && !folding.has(item.id) &&
                      "transition-opacity",
                    hidden && !outgoing && "hidden",
                  )}
                >
                  <ToastMessage
                    variant={shownVariant}
                    expanded={expanded || Boolean(outgoing)}
                    action={
                      action
                        ? {
                            label: action.label,
                            onClick: () => {
                              const result = action.onClick(item.id);
                              if (result !== false) close(item.id);
                            },
                          }
                        : undefined
                    }
                    onDismiss={() => close(item.id)}
                  >
                    {message}
                  </ToastMessage>
                </Toast.Root>
              </div>
            );
          })}
        </div>
        {afterCount > 0 && (
          <SubStack
            count={afterCount}
            direction="after"
            onOpen={() => go(-1)}
            transition={transition}
          />
        )}
      </div>
    </motion.div>
  );
}

function visibleCards(viewport: HTMLElement) {
  return Array.from(
    viewport.querySelectorAll<HTMLElement>(
      '[data-slot="toast"]:not([data-stack-hidden]):not([data-ending-style]):not([data-swiping])',
    ),
  );
}

function canAnimateStack(node: HTMLElement) {
  const reduced = node.ownerDocument.defaultView?.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  return (
    typeof node.animate === "function" &&
    !reduced &&
    node.ownerDocument.documentElement.dataset.uiMotion !== "none"
  );
}

function useStackTransition(expanded: boolean) {
  const viewport = useRef<HTMLDivElement>(null);
  const previous = useRef(new Map<HTMLElement, DOMRect>());
  const animations = useRef<Animation[]>([]);
  const [folding, setFolding] = useState<ReadonlyMap<string, DOMRect>>();

  const capture = (opening: boolean) => {
    const node = viewport.current;
    previous.current = new Map();
    if (!node || !canAnimateStack(node)) {
      setFolding(undefined);
      return;
    }
    const outgoing = new Map<string, DOMRect>();
    const bounds = node.firstElementChild?.getBoundingClientRect();
    for (const card of visibleCards(node)) {
      const rect = card.getBoundingClientRect();
      previous.current.set(card, rect);
      const id = card.parentElement?.dataset.toastId;
      if (
        !opening && id && bounds &&
        rect.bottom > bounds.top && rect.top < bounds.bottom
      ) {
        outgoing.set(id, rect);
      }
    }
    setFolding(outgoing.size ? outgoing : undefined);
  };

  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = new Map();
    // Capture happens before cancellation so a reversal starts on the
    // intermediate frame the pointer actually saw.
    animations.current.forEach((animation) => animation.cancel());
    animations.current = [];
    const node = viewport.current;
    node?.style.removeProperty("--toast-folded-height");
    if (!node || !from.size || !canAnimateStack(node)) {
      setFolding(undefined);
      return;
    }

    const cards = visibleCards(node);
    const originalTransitions = cards.map((card) => card.style.transitionProperty);
    // Read the destination after suppressing the root's CSS transition for this
    // layout change. Subsequent swipes and dismissals still own that transform.
    cards.forEach((card) => {
      card.style.transitionProperty = "none";
    });
    // Cards that were hidden on the older page may still have zero measured
    // height in the manager. Supply the front card's natural height for this
    // layout read so the folded transforms are valid before the observer runs.
    const foldedHeight = folding && cards.at(-1)?.offsetHeight;
    if (foldedHeight) {
      node.style.setProperty("--toast-folded-height", `${foldedHeight}px`);
    }
    const front = Array.from(from.values()).at(-1);
    const poses = cards.map((card) => ({
      layer: card.parentElement!,
      end: card.getBoundingClientRect(),
      start: from.get(card),
      origin: card.parentElement!.getBoundingClientRect(),
    }));
    cards.forEach((card, index) => {
      card.style.transitionProperty = originalTransitions[index] ?? "";
    });

    const timing = { duration: 270, easing: `cubic-bezier(${easeOut.join(",")})` };
    const handoffOffset = 0.8;
    const replacements = poses.filter(({ start }) => !start).reverse();
    const handoffs = new Map<HTMLElement, DOMRect>();
    const departing = Array.from(
      node.querySelectorAll<HTMLElement>("[data-folding]"),
    )
      .reverse()
      .map((layer, index) => {
        const start = layer.getBoundingClientRect();
        const replacement = replacements[index];
        if (replacement) handoffs.set(replacement.layer, start);
        return { layer, start, end: replacement?.end ?? poses[0]?.end ?? start };
      });

    for (const { layer, end, start, origin } of poses) {
      const source = start ?? handoffs.get(layer) ?? (expanded ? front : end);
      if (!source || !end.width || !end.height) continue;
      const sx = source.width / end.width;
      const sy = source.height / end.height;
      const x = source.left - origin.left - (end.left - origin.left) * sx;
      const y = source.top - origin.top - (end.top - origin.top) * sy;
      if (start && Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && sx === 1 && sy === 1) {
        continue;
      }

      animations.current.push(
        layer.animate(
          [
            {
              transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy})`,
              opacity: start ? 1 : 0,
            },
            ...(!start && departing.length
              ? [{ offset: handoffOffset, opacity: 0 }]
              : []),
            { transform: "none", opacity: 1 },
          ],
          timing,
        ),
      );
    }
    if (folding) {
      // Pair cards from the front of the stack. Each departing card follows
      // the same trajectory as its replacement and hands off near the end.
      const leaving = departing.map(({ layer, start, end }) => {
        const x = end.left - start.left;
        const y = end.top - start.top;
        const sx = start.width ? end.width / start.width : 1;
        const sy = start.height ? end.height / start.height : 1;
        return layer.animate(
          [
            { transform: "none", opacity: 1 },
            { offset: handoffOffset, opacity: 1 },
            {
              transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy})`,
              opacity: 0,
            },
          ],
          { ...timing, fill: "forwards" },
        );
      });
      const batch = animations.current;
      batch.push(...leaving);
      void Promise.allSettled(leaving.map((animation) => animation.finished))
        .then(() => {
          if (animations.current !== batch) return;
          node.style.removeProperty("--toast-folded-height");
          setFolding((current) => current === folding ? undefined : current);
        });
    }
    if (expanded) {
      const earlier = node.querySelector(
        '[data-slot="toast-substack"][data-direction="before"]',
      );
      if (earlier) {
        animations.current.push(
          earlier.animate(
            [{ translate: "0 8px", opacity: 0 }, { translate: "none", opacity: 1 }],
            timing,
          ),
        );
      }
    }
  }, [expanded]);

  useEffect(
    () => () => {
      animations.current.forEach((animation) => animation.cancel());
      animations.current = [];
    },
    [],
  );

  return { viewport, capture, folding };
}

// Where toasts appear. Mounted by the signed-in pages, so signing out takes
// any open toasts with it. Expanded, each page has `perGroup` slots: all but
// the last are toasts, and the last is a sub-stack of what remains.
export function Toaster({ perGroup = 4 }: { perGroup?: number } = {}) {
  const [expanded, setExpanded] = useState(false);
  const nextExpanded = useRef(false);
  const pointerInside = useRef(false);
  const focusInside = useRef(false);
  // A touch screen has no hover: a tap opens the stack, and it stays open
  // until a touch lands outside it or its last toast goes.
  const tapped = useRef(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const { viewport, capture, folding } = useStackTransition(expanded);
  const sync = () => {
    const next = pointerInside.current || focusInside.current || tapped.current;
    if (next === nextExpanded.current) return;
    nextExpanded.current = next;
    capture(next);
    setExpanded(next);
  };
  const syncRef = useRef(sync);
  syncRef.current = sync;
  useEffect(() => {
    if (!expanded) return;
    const node = viewport.current;
    if (!node) return;
    const doc = node.ownerDocument;
    const onPointerDown = (event: PointerEvent) => {
      if (!tapped.current || node.contains(event.target as Node)) return;
      tapped.current = false;
      // Tapping elsewhere doesn't always move focus out of the stack.
      const focused = doc.activeElement;
      focusInside.current =
        node.contains(focused) && focused?.matches(":focus-visible") === true;
      syncRef.current();
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    return () => doc.removeEventListener("pointerdown", onPointerDown, true);
  }, [expanded, viewport]);
  return (
    <Toast.Provider toastManager={manager} limit={100}>
      <Toast.Portal>
        <Toast.Viewport
          ref={viewport}
          className={viewportClasses}
          data-slot="toast-viewport"
          onPointerEnter={(event) => {
            if (event.pointerType === "touch") return;
            pointerInside.current = true;
            sync();
          }}
          onPointerLeave={(event) => {
            // A finger leaves as soon as it lifts; taps are handled below.
            if (event.pointerType === "touch") return;
            pointerInside.current = false;
            const viewport = event.currentTarget;
            const focused = viewport.ownerDocument.activeElement;
            // A click can move focus into the stack without showing a focus ring.
            focusInside.current =
              viewport.contains(focused) &&
              focused?.matches(":focus-visible") === true;
            sync();
          }}
          onPointerDown={(event) => {
            touchStart.current =
              event.pointerType === "touch"
                ? { x: event.clientX, y: event.clientY }
                : null;
          }}
          onPointerUp={(event) => {
            const start = touchStart.current;
            touchStart.current = null;
            // A swipe dismisses a toast rather than opening the stack.
            if (
              event.pointerType !== "touch" ||
              !start ||
              Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10
            ) {
              return;
            }
            tapped.current = true;
            sync();
          }}
          onPointerCancel={() => {
            touchStart.current = null;
          }}
          onFocusCapture={() => {
            focusInside.current = true;
            sync();
          }}
          onBlurCapture={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node)) return;
            focusInside.current = false;
            sync();
          }}
        >
          <ToastList
            expanded={expanded}
            folding={folding}
            perGroup={Math.max(2, Math.floor(perGroup))}
            onEmpty={() => {
              if (!tapped.current) return;
              tapped.current = false;
              sync();
            }}
          />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}
function show(
  variant: ToastVariant,
  message: ReactNode,
  { duration = defaultDuration, action }: ToastOptions = {},
) {
  manager.add<ToastData>({
    data: { variant, message, action },
    // 0 keeps it until dismissed.
    timeout: toTimeout(duration),
  });
}
// A short-lived message for a finished action: `toast.success("Saved.")`, or
// `toast.error(message, { duration: Infinity })` to keep it until dismissed.
export const toast = {
  success: (message: ReactNode, options?: ToastOptions) =>
    show("success", message, options),
  error: (message: ReactNode, options?: ToastOptions) =>
    show("error", message, options),
  // Updates a toast in place, e.g. an action that turns its result into the
  // next step. Its timer restarts.
  update: (id: string, options: ToastUpdateOptions) => {
    manager.update<ToastData>(id, (previous) => {
      const data = previous.data ?? ({} as ToastData);
      return {
        data: {
          ...data,
          variant: options.variant ?? data.variant,
          message: options.message ?? data.message,
          action:
            options.action === undefined ? data.action : options.action,
        },
        timeout:
          options.duration === undefined
            ? previous.timeout
            : toTimeout(options.duration),
      };
    });
  },
  dismiss: (id?: string) => manager.close(id),
  // Shows a loading toast, then updates that same toast to success or error.
  promise<T>(promise: Promise<T>, options: ToastPromiseOptions<T>): Promise<T> {
    const text = (
      value: ReactNode | ((result: T) => ReactNode),
      result: T,
    ) => (typeof value === "function" ? value(result) : value);
    return manager.promise<T, ToastData>(promise, {
      loading: {
        data: { variant: "loading", message: options.loading },
        timeout: 0,
      },
      success: (value) => ({
        data: { variant: "success", message: text(options.success, value) },
        timeout: toTimeout(options.duration),
      }),
      error: (error) => ({
        data: { variant: "error", message: text(options.error, error) },
        timeout: toTimeout(options.duration),
      }),
    });
  },
};
