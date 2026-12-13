// Source: ui.harlew.com
// Component: dialog
// Version: 0.12.0

import {
  forwardRef,
  useRef,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { cx } from "@/lib/lewui/cx";
import { focusedElement, ReturnFocus } from "@/lib/lewui/return-focus";

export type DialogSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

const sizeClasses: Record<DialogSize, string> = {
  xs: "sm:max-w-96",
  sm: "sm:max-w-md",
  md: "sm:max-w-lg",
  lg: "sm:max-w-2xl",
  xl: "sm:max-w-3xl",
  "2xl": "sm:max-w-5xl",
};

const backdropClasses = [
  "fixed inset-0 z-(--ui-z-dialog) bg-overlay",
  "transition-opacity ease-out duration-(--ui-duration-dialog)",
  "starting:opacity-0",
  "data-starting-style:opacity-0",
  "data-ending-style:opacity-0 data-ending-style:duration-(--ui-duration-dialog-exit)",
].join(" ");

// The viewport is a flex column: two spacers split the free height 1:3 above
// and below (the panel a quarter of the way down), while the panel itself is
// capped at the dynamic viewport height. On phones it anchors to the bottom.
const viewportClasses = [
  "fixed inset-0 z-(--ui-z-dialog) flex flex-col items-center overflow-hidden p-4",
  "max-sm:justify-end max-sm:p-0",
].join(" ");

const panelClasses = [
  "relative flex w-full min-h-0 flex-col",
  // A 1px border rather than a ring, so the edge stays even at a fractional
  // zoom; the padding and gutter are a pixel less, keeping the content 32px
  // from the panel's outer edge. As a bottom sheet on phones only the top
  // edge has a border: the sides and bottom meet the screen's edges.
  "rounded-dialog border border-border bg-card text-card-foreground shadow-overlay",
  "max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)]",
  "[--dialog-px:calc(2rem-1px)] max-sm:[--dialog-px:2rem]",
  "px-(--dialog-px) py-7.75 max-sm:rounded-b-none max-sm:rounded-t-[calc(var(--ui-radius-dialog)*1.5)]",
  "max-sm:border-x-0 max-sm:border-b-0 max-sm:pb-[calc(2rem+env(safe-area-inset-bottom))]",
  "[--gutter:calc(2rem-1px)]",
  "outline-hidden forced-colors:outline forced-colors:outline-1",
  "transition-[opacity,scale,translate] ease-out duration-(--ui-duration-dialog)",
  "starting:opacity-0 starting:scale-[0.98]",
  "data-starting-style:opacity-0 data-starting-style:scale-[0.98]",
  "data-ending-style:opacity-0 data-ending-style:scale-[0.99]",
  "data-ending-style:duration-(--ui-duration-dialog-exit)",
  "max-sm:starting:scale-100 max-sm:data-starting-style:scale-100 max-sm:data-ending-style:scale-100",
  "max-sm:starting:translate-y-12 max-sm:data-starting-style:translate-y-12",
  "max-sm:data-ending-style:translate-y-8",
  "data-nested:border-foreground/20",
  "data-[nested-dialog-open]:scale-[0.98] data-[nested-dialog-open]:duration-(--ui-duration-dialog-exit)",
  // A form is the dialog's only child in most forms: let it carry the column
  // so the body can be the one scrolling region.
  "[&>form]:flex [&>form]:min-h-0 [&>form]:flex-1 [&>form]:flex-col",
].join(" ");

export type DialogProps = {
  open: boolean;
  // Called on every dismiss request: Escape, a backdrop click or a close
  // control. The simple form; onOpenChange gets the same request as a boolean.
  onClose?: () => void;
  onOpenChange?: (open: boolean) => void;
  size?: DialogSize;
  className?: string;
  children?: ReactNode;
};

// A modal panel for focused work. Base UI supplies the focus trap, Escape,
// backdrop dismissal, scroll lock and the title/description wiring; the panel
// caps itself at the dynamic viewport height and only DialogBody scrolls, so
// the title and footer stay in view.
export function Dialog({
  open,
  onClose,
  onOpenChange,
  size = "md",
  className,
  children,
}: DialogProps) {
  // The element focused when this opening began. Recorded during render,
  // before Base UI moves focus into the popup.
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) {
    opener.current =
      typeof document === "undefined" ? null : focusedElement();
  }
  wasOpen.current = open;
  return (
    <BaseDialog.Root
      open={open}
      onOpenChange={(next) => {
        onOpenChange?.(next);
        if (!next) onClose?.();
      }}
    >
      <BaseDialog.Portal>
        <BaseDialog.Backdrop
          forceRender
          data-slot="dialog-backdrop"
          className={backdropClasses}
        />
        <BaseDialog.Viewport className={viewportClasses}>
          <div aria-hidden="true" className="hidden min-h-0 sm:block sm:flex-1" />
          <BaseDialog.Popup
            data-slot="dialog-panel"
            finalFocus={false}
            className={cx(panelClasses, sizeClasses[size], className)}
          >
            <ReturnFocus opener={opener.current} />
            {children}
          </BaseDialog.Popup>
          <div
            aria-hidden="true"
            className="hidden min-h-0 sm:block sm:flex-[3]"
          />
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export function DialogTitle({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof BaseDialog.Title>) {
  return (
    <BaseDialog.Title
      data-slot="dialog-title"
      {...props}
      className={(state) =>
        cx(
          "font-heading font-(--ui-heading-weight)",
          "text-lg/6 text-balance text-foreground sm:text-base/6",
          typeof className === "function" ? className(state) : className,
        )
      }
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof BaseDialog.Description>) {
  return (
    <BaseDialog.Description
      data-slot="dialog-description"
      {...props}
      className={(state) =>
        cx(
          "mt-2 text-base/6 text-pretty text-muted-foreground sm:text-sm/6",
          typeof className === "function" ? className(state) : className,
        )
      }
    />
  );
}

export function DialogBody({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      data-slot="dialog-body"
      {...props}
      className={cx(
        // Full-panel width, with its own padding back to the panel's text
        // line, so a table can bleed to the panel's edges inside the scroller.
        "mt-6 -mx-(--dialog-px) min-h-0 flex-1 overflow-y-auto overscroll-contain px-(--dialog-px)",
        className,
      )}
    />
  );
}

export function DialogFooter({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      {...props}
      className={cx(
        "mt-8 flex flex-col-reverse gap-3 [&>*]:w-full",
        "sm:flex-row sm:justify-end sm:gap-3 sm:[&>*]:w-auto",
        className,
      )}
    />
  );
}

// A slot that asks the dialog to close, wrapping Base UI's Close. Put a
// Button inside it (or pass `render` with the button itself).
export const DialogClose = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof BaseDialog.Close>
>(function DialogClose({ className, ...props }, ref) {
  return (
    <BaseDialog.Close
      ref={ref}
      data-slot="dialog-close"
      {...props}
      className={className}
    />
  );
});
