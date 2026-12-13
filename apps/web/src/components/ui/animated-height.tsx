// Source: ui.harlew.com
// Component: animated-height
// Version: 0.12.0

import { AnimatePresence, usePresence, useReducedMotion } from "motion/react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { animateHeight, type HeightRun } from "@/lib/lewui/animate-height";

type AnimatedHeightProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  /** Mounts the content and grows it in; closing shrinks it, then unmounts. */
  open: boolean;
  children: ReactNode;
  /**
   * Grow in on the first render too. Off by default, so content that loads
   * open (history, a restored panel) is simply there.
   */
  initial?: boolean;
  /** Classes for the measured content box. Padding belongs here. */
  className?: string;
  /** Called once a close has finished and the content has unmounted. */
  onClosed?: () => void;
};

type HeightState = HeightRun & { leaving: boolean };

/**
 * A disclosure body whose height follows its content: it grows from 0 when
 * opened, shrinks to 0 before it unmounts, and glides to each new height as
 * streamed content arrives, all on `springs.follow` with a short fade. The
 * children mount only while open, and the box clips only while it moves, so
 * focus rings inside are not cut off. Under reduced motion every change is
 * instant. Other props (an `id` for `aria-controls`, a `role`) go on the
 * outer box.
 */
export function AnimatedHeight({
  open,
  initial = false,
  onClosed,
  ...props
}: AnimatedHeightProps) {
  // A panel open at mount shows at once unless `initial` asks otherwise;
  // once it has closed, every later open grows in.
  const [openAtMount, setOpenAtMount] = useState(open);
  if (!open && openAtMount) setOpenAtMount(false);
  return (
    <AnimatePresence initial={false} onExitComplete={onClosed}>
      {open && (
        <AnimatedHeightPanel
          key="panel"
          grow={initial || !openAtMount}
          {...props}
        />
      )}
    </AnimatePresence>
  );
}

function AnimatedHeightPanel({
  grow,
  children,
  className,
  ...rest
}: Omit<AnimatedHeightProps, "open" | "initial" | "onClosed"> & { grow: boolean }) {
  const reduce = useReducedMotion() ?? false;
  const [isPresent, safeToRemove] = usePresence();
  const boxRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<HeightState>({
    height: 0,
    leaving: false,
    reduce,
  });

  useLayoutEffect(() => {
    stateRef.current.reduce = reduce;
  }, [reduce]);

  // Mount: grow in when asked, then follow the content's height.
  useLayoutEffect(() => {
    const box = boxRef.current;
    const content = contentRef.current;
    if (!box || !content) return;
    const state = stateRef.current;
    if (grow) {
      box.style.height = "0px";
      animateHeight(box, state, content.offsetHeight, { fade: "in" });
    } else {
      state.height = content.offsetHeight;
    }
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const height = content.offsetHeight;
            if (state.leaving || height === state.height) return;
            animateHeight(box, state, height);
          });
    observer?.observe(content);
    return () => {
      observer?.disconnect();
      state.controls?.stop();
    };
    // Mount only: `grow` matters for the first frame and no later.
  }, []);

  // Closing shrinks to 0 before the content unmounts. Reopening mid-way
  // turns it back from wherever it is. A passive effect, because
  // AnimatePresence starts tracking the exit in its own layout effect, after
  // this child's; an instant close must not report done before that.
  useEffect(() => {
    const box = boxRef.current;
    const state = stateRef.current;
    if (!box) return;
    if (!isPresent) {
      state.leaving = true;
      animateHeight(box, state, 0, { fade: "out", done: safeToRemove });
    } else if (state.leaving) {
      state.leaving = false;
      animateHeight(box, state, contentRef.current?.offsetHeight ?? 0, {
        fade: "in",
      });
    }
  }, [isPresent, safeToRemove]);

  return (
    <div ref={boxRef} data-slot="animated-height" {...rest}>
      <div ref={contentRef} className={className}>
        {children}
      </div>
    </div>
  );
}
