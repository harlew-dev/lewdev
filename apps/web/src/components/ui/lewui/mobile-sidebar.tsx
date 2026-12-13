// Source: ui.harlew.com
// Component: mobile-sidebar
// Version: 0.12.0

import {
  useEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { cx } from "@/lib/lewui/cx";
import {
  focusedElement,
  ReturnFocus,
} from "@/lib/lewui/return-focus";
import {
  SidebarCloseContext,
  SidebarToggleContext,
} from "@/components/ui/sidebar-context";
import { Icon } from "@/components/ui/icon";

const backdropClasses = [
  "fixed inset-0 z-(--ui-z-dialog) bg-shade-950/30 lg:hidden",
  "transition-opacity ease-out duration-(--ui-duration-drawer)",
  "data-starting-style:opacity-0 data-ending-style:opacity-0",
  "data-ending-style:duration-(--ui-duration-drawer-exit)",
].join(" ");

const tabbable =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function tabbables(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(tabbable)).filter(
    (element) =>
      !element.hasAttribute("hidden") &&
      element.getAttribute("aria-hidden") !== "true",
  );
}

const popupClasses = [
  // The panel's 1px border takes the pixel of padding a ring would have sat in,
  // so the panel's content keeps its place.
  "fixed inset-y-0 start-0 z-(--ui-z-dialog) flex h-dvh w-full max-w-80 p-1.75 lg:hidden",
  "outline-hidden",
  "transition-[translate,opacity] ease-out duration-(--ui-duration-drawer)",
  "data-starting-style:-translate-x-full data-starting-style:opacity-0",
  "data-ending-style:-translate-x-full data-ending-style:opacity-0",
  "data-ending-style:duration-(--ui-duration-drawer-exit)",
  "rtl:data-starting-style:translate-x-full rtl:data-ending-style:translate-x-full",
  "motion-reduce:data-starting-style:translate-x-0 motion-reduce:data-ending-style:translate-x-0",
].join(" ");

// The close toggle sits at the panel's top inline end, inset like the
// header's own padding (16px), so it lines up with the header's first row:
// both are 44px tall on phones and 36px from sm up, like the sidebar's items.
// The header reserves that much inline space so its content never runs
// underneath.
const panelStyle = {
  "--sidebar-header-padding-end": "calc(1rem + 2.75rem + 0.5rem)",
} as CSSProperties;

// The app's mobile navigation. A Base UI dialog styled as a slide-over panel:
// it traps focus, closes on Escape or a backdrop click, locks page scroll and
// returns focus to whatever opened it. Any anchor click inside it also closes
// it, so a link in a menu rendered in the panel works too.
//
// Internal to the layouts; apps use SidebarLayout or StackedLayout.
export function MobileSidebar({
  open,
  onOpenChange,
  close,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // A close control rendered above the panel's content, usually a
  // <SidebarToggle />. It receives the panel's "Close navigation" context.
  close?: ReactNode;
  children: ReactNode;
}) {
  // Recorded during render, before Base UI moves focus into the popup.
  const opener = useRef<HTMLElement | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) {
    opener.current = typeof document === "undefined" ? null : focusedElement();
  }
  wasOpen.current = open;
  const closePanel = () => onOpenChange(false);

  // A menu inside the panel portals its links outside the popup, so listen on
  // the document: any anchor click closes the panel, wherever the anchor
  // was rendered. The page behind a modal is inert, so this only sees the
  // panel's own links and overlays opened from it.
  useEffect(() => {
    if (!open) return;
    function onClick(event: MouseEvent) {
      const target = event.target;
      if (target instanceof Element && target.closest("a")) closePanel();
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [open]);

  // A modal drawer starts with focus inside it: the close control when there
  // is one, otherwise the first item. Base UI normally does this; this also
  // covers a touch open, where it would otherwise leave focus on the popup
  // itself. Tab is wrapped by hand (trapTab) so focus never stops on Base
  // UI's invisible focus guards at the panel's edges.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const surface = popup.current;
      if (!surface) return;
      const active = document.activeElement;
      if (surface.contains(active) && active !== surface) return;
      const first = tabbables(surface)[0];
      (first ?? surface).focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  function trapTab(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const surface = popup.current;
    if (!surface) return;
    const items = tabbables(surface);
    if (items.length === 0) {
      event.preventDefault();
      surface.focus();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !surface.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !surface.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop
          forceRender
          data-slot="mobile-sidebar-backdrop"
          className={backdropClasses}
        />
        <BaseDialog.Popup
          ref={popup}
          aria-label="Navigation"
          aria-modal="true"
          data-slot="mobile-sidebar"
          finalFocus={false}
          onKeyDown={trapTab}
          className={popupClasses}
        >
          <ReturnFocus opener={opener.current} />
          <div
            data-slot="mobile-sidebar-panel"
            style={panelStyle}
            className={cx(
              "relative flex h-full min-h-0 w-full flex-col overflow-hidden",
              "rounded-panel bg-card text-card-foreground shadow-surface",
              // A border rather than a ring, so the edge stays even at a
              // fractional zoom.
              "border border-foreground/5 dark:border-foreground/10",
            )}
          >
            <SidebarToggleContext.Provider
              value={{
                label: "Close navigation",
                icon: <Icon name="sidebar" />,
                onClick: closePanel,
              }}
            >
              <SidebarCloseContext.Provider value={closePanel}>
                {close && (
                  <div className="absolute end-4 top-4 z-10">{close}</div>
                )}
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                  {children}
                </div>
              </SidebarCloseContext.Provider>
            </SidebarToggleContext.Provider>
          </div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
