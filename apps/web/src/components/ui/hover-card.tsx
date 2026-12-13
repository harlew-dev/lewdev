// Source: ui.harlew.com
// Component: hover-card
// Version: 0.12.0

import {
  createContext,
  forwardRef,
  useContext,
  useId,
  useState,
  useSyncExternalStore,
  type AnchorHTMLAttributes,
  type ComponentPropsWithoutRef,
  type ElementType,
  type ReactElement,
  type ReactNode,
} from "react";
import { PreviewCard as BasePreviewCard } from "@base-ui/react/preview-card";
import { cx } from "@/lib/lewui/cx";
import { popoverPanel } from "@/lib/lewui/transitions";
import { popupClasses } from "@/components/ui/lewui/control-shell";

// The card is only for pointers that can hover: a phone gets the trigger as a
// plain link or button, with no popup and no added description.
const hoverQuery = "(hover: hover) and (pointer: fine)";

function subscribeToHover(onChange: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(hoverQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isHoverCapable() {
  return typeof window === "undefined" || !window.matchMedia
    ? true
    : window.matchMedia(hoverQuery).matches;
}

type HoverCardContextValue = {
  enabled: boolean;
  open: boolean;
  contentId: string;
};

const HoverCardContext = createContext<HoverCardContextValue | null>(null);

function useHoverCard() {
  const context = useContext(HoverCardContext);
  if (!context) {
    throw new Error("HoverCard parts must be used inside <HoverCard>.");
  }
  return context;
}

type BaseHoverCardProps = Omit<
  ComponentPropsWithoutRef<typeof BasePreviewCard.Root>,
  "children"
> & { children?: ReactNode };

// A preview of a person or link that opens after a short hover or keyboard
// focus and stays open while the pointer travels into it. Base UI owns the
// hover bridge and Escape handling; the content is read only.
export function HoverCard({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  children,
}: BaseHoverCardProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const enabled = useSyncExternalStore(
    subscribeToHover,
    isHoverCapable,
    () => true,
  );
  const contentId = useId();
  const open = openProp ?? uncontrolledOpen;

  const context: HoverCardContextValue = { enabled, open, contentId };

  return (
    <HoverCardContext.Provider value={context}>
      {enabled ? (
        <BasePreviewCard.Root
          open={open}
          onOpenChange={(next, details) => {
            if (openProp === undefined) setUncontrolledOpen(next);
            onOpenChange?.(next, details);
          }}
        >
          {children}
        </BasePreviewCard.Root>
      ) : (
        children
      )}
    </HoverCardContext.Provider>
  );
}

type HoverCardTriggerProps = Omit<
  ComponentPropsWithoutRef<typeof BasePreviewCard.Trigger>,
  "render" | "children" | "className" | "delay" | "closeDelay"
> & {
  // An element that forwards its ref and passes on the props it is given.
  as?: ElementType;
  // The Base UI spelling: a trigger element rendered in place of the link.
  render?: ReactElement;
  // Milliseconds of hover or focus before the first card opens.
  openDelay?: number;
  // Grace after the pointer leaves, so it can travel into the card.
  closeDelay?: number;
  className?: string;
  children?: ReactNode;
};

// The trigger is an <a> by default; give it an href. On a touch-only device it
// is rendered exactly as given, without the popup.
export const HoverCardTrigger = forwardRef<
  HTMLElement,
  HoverCardTriggerProps
>(function HoverCardTrigger(
  {
    as,
    render,
    openDelay = 500,
    closeDelay = 140,
    className,
    children,
    ...props
  },
  ref,
) {
  const { enabled, open, contentId } = useHoverCard();

  if (!enabled) {
    if (render) return render;
    if (as) {
      const Component = as;
      return (
        <Component ref={ref as never} className={className} {...props}>
          {children}
        </Component>
      );
    }
    return (
      <a
        ref={ref as never}
        className={className}
        {...(props as AnchorHTMLAttributes<HTMLAnchorElement>)}
      >
        {children}
      </a>
    );
  }

  const triggerProps = {
    ...props,
    "aria-describedby":
      [props["aria-describedby"], open ? contentId : undefined]
        .filter(Boolean)
        .join(" ") || undefined,
    delay: openDelay,
    closeDelay,
  };

  if (as) {
    const Component = as;
    return (
      <BasePreviewCard.Trigger
        {...triggerProps}
        ref={ref as never}
        render={<Component className={className} />}
      >
        {children}
      </BasePreviewCard.Trigger>
    );
  }

  if (render) {
    return (
      <BasePreviewCard.Trigger
        {...triggerProps}
        ref={ref as never}
        render={render}
      >
        {children}
      </BasePreviewCard.Trigger>
    );
  }

  return (
    <BasePreviewCard.Trigger
      {...triggerProps}
      ref={ref as never}
      className={className}
    >
      {children}
    </BasePreviewCard.Trigger>
  );
});

type HoverCardContentProps = Omit<
  ComponentPropsWithoutRef<typeof BasePreviewCard.Popup>,
  "children" | "className"
> &
  Pick<
    ComponentPropsWithoutRef<typeof BasePreviewCard.Positioner>,
    "side" | "align" | "sideOffset"
  > & {
    // Draws the card's pointer.
    arrow?: boolean;
    className?: string;
    children?: ReactNode;
  };

// The card surface: positioned from the trigger, with the shared popup motion
// and the panel's origin at whichever side it opened on.
export function HoverCardContent({
  side,
  align,
  sideOffset = 8,
  arrow = false,
  className,
  children,
  ...props
}: HoverCardContentProps) {
  const { enabled, contentId } = useHoverCard();
  if (!enabled) return null;

  return (
    <BasePreviewCard.Portal>
      <BasePreviewCard.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        className="z-(--ui-z-popover) outline-hidden"
      >
        <BasePreviewCard.Popup
          {...props}
          id={contentId}
          role="tooltip"
          data-slot="hover-card"
          className={cx(
            popoverPanel,
            popupClasses,
            "w-72 max-w-[calc(100vw-2rem)] max-h-(--available-height) overflow-y-auto p-3.75",
            className,
          )}
        >
          {arrow && (
            <BasePreviewCard.Arrow
              data-slot="hover-card-arrow"
              className="relative block h-1.5 w-3 overflow-clip data-[side=bottom]:-top-1.75 data-[side=top]:-bottom-1.75 data-[side=top]:rotate-180 data-[side=left]:-right-2.25 data-[side=left]:rotate-90 data-[side=right]:-left-2.25 data-[side=right]:-rotate-90 before:absolute before:bottom-0 before:left-1/2 before:size-2.5 before:-translate-x-1/2 before:translate-y-1/2 before:rotate-45 before:border before:border-border before:bg-popover before:content-['']"
            />
          )}
          {children}
        </BasePreviewCard.Popup>
      </BasePreviewCard.Positioner>
    </BasePreviewCard.Portal>
  );
}
