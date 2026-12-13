// Source: ui.harlew.com
// Component: tooltip
// Version: 0.12.0

import {
  cloneElement,
  forwardRef,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  version,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { mergeProps } from "@base-ui/react/merge-props";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { cx } from "@/lib/lewui/cx";
import { popoverPanel } from "@/lib/lewui/transitions";

// The ref an element was created with: a prop from React 19, the element's
// own field before.
function elementRef(element: ReactElement): Ref<HTMLElement> | undefined {
  if (Number(version.split(".")[0]) >= 19)
    return (element.props as { ref?: Ref<HTMLElement> }).ref;
  return (element as unknown as { ref?: Ref<HTMLElement> }).ref ?? undefined;
}

// One callback for two refs, stable while they are.
function useMergedRef(
  a: Ref<HTMLElement> | undefined,
  b: Ref<HTMLElement> | undefined,
) {
  return useMemo(() => {
    if (!a) return b;
    if (!b) return a;
    return (node: HTMLElement | null) => {
      const cleanups = [a, b].map((ref) => {
        if (typeof ref === "function") {
          const cleanup = ref(node);
          return typeof cleanup === "function" ? cleanup : () => ref(null);
        }
        ref.current = node;
        return () => {
          ref.current = null;
        };
      });
      return () => cleanups.forEach((cleanup) => cleanup());
    };
  }, [a, b]);
}

// The tooltip's trigger is the child itself, given the tooltip's props as
// Base UI would give them, less `data-popup-open`. That attribute is what
// lewui's triggers hold their hover look on while their menu, listbox,
// popover or card is open; a tooltip opens on keyboard focus too, and isn't
// a popup the child opens, so it must not light the child up.
const TooltipTriggerElement = forwardRef<
  HTMLElement,
  // Base UI adds the trigger's props and state attributes when it renders it.
  { child: ReactElement<Record<string, unknown>>; "data-popup-open"?: string }
>(function TooltipTriggerElement(
  { child, "data-popup-open": _open, ...props },
  ref,
) {
  const merged = useMergedRef(ref, elementRef(child));
  return cloneElement(child, { ...mergeProps(props, child.props), ref: merged });
});

const sides = {
  top: "top",
  bottom: "bottom",
  left: "left",
  right: "right",
} as const;
// Tooltip on Base UI's Tooltip: shows `content` while the pointer is over the
// child or it has keyboard focus, closes on Escape, and labels the child's
// description while open. The child must be focusable, forward its ref, and
// pass on the props it's given. With `onClick` the tooltip itself is
// clickable too, as a shortcut for the pointer ("Click to reveal"); it stays
// open while the pointer is over it. Keyboard users need the same action
// elsewhere. `disabled` keeps it closed without changing the child's place in
// the tree. `open` holds it open whatever the pointer and focus do (a locked
// field's lock, after a try at typing). `contentKey` names what the tooltip
// says ("copy", "copied"): when it changes while the tooltip is showing, the
// old text goes at once and the new one plays the enter, as if the tooltip
// had just opened.
export function Tooltip({
  content,
  placement = "top",
  onClick,
  disabled = false,
  open = false,
  contentKey,
  children,
}: {
  content: ReactNode;
  placement?: keyof typeof sides;
  onClick?: () => void;
  disabled?: boolean;
  open?: boolean;
  contentKey?: string;
  children: ReactElement<{ "aria-describedby"?: string }>;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const visible = !disabled && (shown || open);
  const popup = useRef<HTMLDivElement>(null);
  const shownKey = useRef({ key: contentKey, visible });
  // Before paint, so the old text is never drawn with the new size.
  useLayoutEffect(() => {
    const before = shownKey.current;
    shownKey.current = { key: contentKey, visible };
    const node = popup.current;
    if (!node || !before.visible || !visible || before.key === contentKey)
      return;
    // The enter's own length, which is 0 under reduced motion.
    const duration =
      parseFloat(getComputedStyle(node).getPropertyValue("--ui-duration-tooltip")) || 0;
    if (duration <= 0 || typeof node.animate !== "function") return;
    // Reduced motion keeps the fade and drops the scale, as the CSS does.
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    node.animate(
      still
        ? [{ opacity: 0 }, { opacity: 1 }]
        : [
            { opacity: 0, scale: "0.97" },
            { opacity: 1, scale: "1" },
          ],
      { duration, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  }, [contentKey, visible]);
  // Tooltips are smaller than menus: 13px text, a 0.97 enter and a 100ms
  // exit. Travel comes from the shared popup class.
  const motion = cx(
    "duration-(--ui-duration-tooltip)",
    "data-starting-style:scale-[0.97]",
    "data-ending-style:duration-(--ui-duration-tooltip-exit)",
  );
  // In dark mode the edge is a 1px border rather than a ring, so it stays
  // even at a fractional zoom; the padding there is a pixel less.
  const visual = cx(
    "rounded-tag px-2 py-1 text-caption",
    "bg-tooltip text-tooltip-foreground shadow-control",
    "dark:border dark:border-border dark:px-1.75 dark:py-0.75",
  );
  const classes = cx(popoverPanel, motion, visual);
  return (
    <BaseTooltip.Root
      open={visible}
      onOpenChange={setShown}
      disabled={disabled}
    >
      <BaseTooltip.Trigger
        render={
          <TooltipTriggerElement
            child={cloneElement(children, {
              "aria-describedby":
                [children.props["aria-describedby"], visible ? id : undefined]
                  .filter(Boolean)
                  .join(" ") || undefined,
            })}
          />
        }
      />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner
          side={sides[placement]}
          sideOffset={6}
          className="z-(--ui-z-tooltip)"
        >
          <BaseTooltip.Popup
            ref={popup}
            id={id}
            role="tooltip"
            data-slot="tooltip"
            className={onClick ? cx(popoverPanel, motion) : classes}
          >
            {onClick ? (
              <button
                type="button"
                tabIndex={-1}
                onClick={onClick}
                className={cx(
                  visual,
                  "block cursor-pointer hover:bg-shade-800 dark:hover:bg-shade-600",
                )}
              >
                {content}
              </button>
            ) : (
              content
            )}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
