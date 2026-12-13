// Source: ui.harlew.com
// Component: sidebar-layout
// Version: 0.12.0

import {
  useEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { cx } from "@/lib/lewui/cx";
import { useDockedSidebar } from "@/lib/lewui/use-docked-sidebar";
import { Icon } from "@/components/ui/icon";
import { NavbarButton } from "@/components/ui/navbar";
import { SidebarToggle } from "@/components/ui/sidebar";
import { SidebarToggleContext } from "@/components/ui/sidebar-context";
import { MobileSidebar } from "@/components/ui/lewui/mobile-sidebar";
import { PageCard, SkipLink } from "@/components/ui/lewui/layout-parts";

// How long the desktop sidebar's slide lasts, so it leaves the tab order only
// once it is out of sight. Matches --ui-duration-drawer.
const slideDuration = 300;

// Space the sidebar header leaves at its inline end for the desktop toggle:
// the 16px header padding, the 36px toggle and an 8px gap. Without it the
// toggle would sit on top of the header's workspace menu.
const sidebarHeaderSpace = {
  "--sidebar-header-padding-end": "calc(1rem + 2.25rem + 0.5rem)",
} as CSSProperties;

// SidebarLayout: a docked sidebar beside the page, with a navbar row above it.
// The sidebar can be hidden on desktop (the choice is remembered on this
// device) and it opens as a slide-over panel on phones.
export function SidebarLayout({
  navbar,
  sidebar,
  storageKey,
  pathname,
  contentPadding = true,
  className,
  children,
}: {
  navbar: ReactNode;
  sidebar: ReactNode;
  // Where this device remembers a hidden sidebar. The default is shared.
  storageKey?: string;
  // The app's current pathname: when it changes, the mobile panel closes.
  pathname?: string;
  /** Apply the card's standard responsive padding and centered content width. */
  contentPadding?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { docked, toggle } = useDockedSidebar(storageKey);
  const [showNav, setShowNav] = useState(false);
  const [shownFor, setShownFor] = useState(pathname);
  if (pathname !== shownFor) {
    setShownFor(pathname);
    setShowNav(false);
  }

  // A hidden sidebar is offscreen at once, but stays in the accessibility
  // tree until its slide-out finishes.
  const [hiddenSettled, setHiddenSettled] = useState(!docked);
  useEffect(() => {
    if (docked) {
      setHiddenSettled(false);
      return;
    }
    const timer = window.setTimeout(() => setHiddenSettled(true), slideDuration);
    return () => window.clearTimeout(timer);
  }, [docked]);
  const visuallyHidden = !docked && hiddenSettled;

  return (
    <SidebarToggleContext.Provider
      value={{
        label: docked ? "Hide sidebar" : "Show sidebar",
        icon: <Icon name="sidebar" />,
        onClick: toggle,
      }}
    >
      <div
        data-slot="sidebar-layout"
        className={cx("isolate flex min-h-dvh w-full flex-col bg-background lg:bg-sidebar", className)}
      >
        <SkipLink />

        <aside
          aria-hidden={visuallyHidden ? true : undefined}
          inert={visuallyHidden ? true : undefined}
          style={sidebarHeaderSpace}
          className="fixed inset-y-0 start-0 z-30 hidden w-64 lg:block"
        >
          <div
            onTransitionEnd={(event) => {
              if (event.propertyName === "translate" && !docked)
                setHiddenSettled(true);
            }}
            className={cx(
              "flex h-full w-full flex-col",
              "transition-[translate,opacity] duration-(--ui-duration-drawer) ease-out",
              docked
                ? "translate-x-0 opacity-100"
                : "-translate-x-full opacity-100 rtl:translate-x-full",
              !docked && "motion-reduce:translate-x-0 motion-reduce:opacity-0",
              visuallyHidden && "invisible",
            )}
          >
            {sidebar}
          </div>
        </aside>

        <div
          data-slot="sidebar-layout-header"
          className={cx(
            "relative flex w-full items-start gap-2 overflow-x-clip px-4",
            "transition-[padding] duration-(--ui-duration-drawer) ease-out",
            docked ? "lg:ps-[17rem]" : "lg:ps-4",
          )}
        >
          <div
            data-slot="sidebar-layout-toggle-slot"
            className="flex w-fit shrink-0 items-start py-2.5 lg:w-9 lg:py-0"
          >
            <NavbarButton
              aria-label="Open navigation"
              onClick={() => setShowNav(true)}
              className="lg:hidden"
            >
              <Icon name="sidebar" />
            </NavbarButton>
            {/* One button for both ends: docked it sits at the end of the
                sidebar header (204px in), hidden it glides to the navbar's
                corner. It stays out of the flex row, so a docked layout's
                header row collapses to no height. Docked, it is fixed like
                the sidebar, so scrolling the page doesn't carry it away;
                hidden, it scrolls with the navbar it sits beside. At the
                top of the page both positions are the same point. */}
            <div
              className={cx(
                "z-40 hidden lg:start-4 lg:top-2.5 lg:block",
                "transition-[inset-inline-start,top] duration-(--ui-duration-drawer) ease-out",
                docked
                  ? "lg:fixed lg:start-[calc(16rem-1rem-2.25rem)] lg:top-4"
                  : "lg:absolute",
              )}
            >
              <SidebarToggle />
            </div>
          </div>
          <div
            data-slot="sidebar-layout-navbar"
            data-navbar-state={docked ? "hidden" : "visible"}
            className={cx(
              "grid min-w-0 flex-1 grid-rows-[1fr]",
              "transition-[opacity,grid-template-rows,visibility] duration-(--ui-duration-drawer) ease-out",
              docked
                ? "lg:invisible lg:grid-rows-[0fr] lg:opacity-0"
                : "lg:visible lg:grid-rows-[1fr] lg:opacity-100",
            )}
          >
            <div className="min-h-0 overflow-hidden">{navbar}</div>
          </div>
        </div>

        <main
          id="main"
          tabIndex={-1}
          className={cx(
            // From lg up the card's edges make the top and bottom gutters.
            "flex flex-1 flex-col pb-2 outline-none lg:pb-0",
            "transition-[padding] duration-(--ui-duration-drawer) ease-out",
            "lg:pe-2",
            docked ? "lg:ps-[16rem]" : "lg:ps-2",
            !contentPadding && "min-h-0 min-w-0",
          )}
        >
          <PageCard padded={contentPadding}>{children}</PageCard>
        </main>

        <MobileSidebar
          open={showNav}
          onOpenChange={setShowNav}
          close={<SidebarToggle />}
        >
          {sidebar}
        </MobileSidebar>
      </div>
    </SidebarToggleContext.Provider>
  );
}

export { sidebarStorageKey, useDockedSidebar } from "@/lib/lewui/use-docked-sidebar";
