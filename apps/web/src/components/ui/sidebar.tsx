// Source: ui.harlew.com
// Component: sidebar
// Version: 0.12.0

import {
  createContext,
  forwardRef,
  useContext,
  useId,
  useLayoutEffect,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type ComponentPropsWithoutRef,
  type MouseEvent,
  type ReactNode,
} from "react";
import { LayoutGroup } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { useInteractive } from "@/lib/lewui/interactive";
import { ScrollArea } from "@/components/ui/scroll-area";
import { HitArea } from "@/components/ui/lewui/hit-area";
import {
  NavOverlay,
  currentHighlightForcedColors,
  sidebarBarBox,
  useNavSurface,
  type NavIndicator,
} from "@/components/ui/lewui/nav-overlay";
import {
  Highlight,
  HighlightProvider,
  useHighlight,
  useHighlightGroup,
} from "@/components/ui/highlight";
import { Icon } from "@/components/ui/icon";
import { Link } from "@/components/ui/link";
import { SidebarToggleContext, useCloseSidebar } from "@/components/ui/sidebar-context";

// Whether an item in the sidebar holding `element` has its menu open (Base
// UI's data-popup-open on the trigger). The hover highlight stays on that
// item until the menu closes, as a button keeps its hover look.
function holdsOpenItem(element: Element) {
  return Boolean(
    element
      .closest("[data-slot=sidebar]")
      ?.querySelector("[data-nav-item][data-popup-open]"),
  );
}

// How the sidebar marks its current item, and whether no item holds the
// hover highlight: with the "highlight" indicator the current link takes it
// then, so it rests there and slides out to a hovered item and back. With
// nowhere to rest (`resting` false), it fades out on the last item hovered,
// and the next one slides it over from there.
const SidebarIndicatorContext = createContext<{
  indicator: NavIndicator;
  idle: boolean;
  resting: boolean;
}>({ indicator: "line", idle: false, resting: false });

// Sidebar: the app's side navigation. The whole sidebar is one highlight and
// one indicator group, so the hover tint and the current-page bar slide
// between items even across groups (body to footer).
export function Sidebar({
  "aria-label": ariaLabel = "Main",
  indicator = "line",
  className,
  children,
  onPointerLeave,
  ...props
}: ComponentPropsWithoutRef<"nav"> & { indicator?: NavIndicator }) {
  const { containerRef, current, resting, instant } = useNavSurface<HTMLElement>(
    sidebarBarBox,
    indicator,
  );
  const highlight = useHighlightGroup();
  const layout = useId();

  return (
    <SidebarIndicatorContext.Provider
      value={{ indicator, idle: highlight.active === null, resting }}
    >
      <HighlightProvider value={highlight}>
        <LayoutGroup id={layout}>
          <nav
            {...props}
            ref={containerRef}
            aria-label={ariaLabel}
            data-slot="sidebar"
            onPointerLeave={(event) => {
              if (
                !event.currentTarget.contains(document.activeElement) &&
                !holdsOpenItem(event.currentTarget)
              )
                highlight.setActive(null);
              onPointerLeave?.(event);
            }}
            onBlur={(event) => {
              if (
                !event.currentTarget.contains(event.relatedTarget as Node) &&
                !holdsOpenItem(event.currentTarget)
              )
                highlight.setActive(null);
            }}
            className={cx(
              "relative isolate flex h-full min-h-0 flex-col text-foreground",
              className,
            )}
          >
            <NavOverlay current={current} hover={null} instant={instant} />
            {children}
          </nav>
        </LayoutGroup>
      </HighlightProvider>
    </SidebarIndicatorContext.Provider>
  );
}

export function SidebarHeader({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      data-slot="sidebar-header"
      {...props}
      className={cx(
        "flex shrink-0 flex-col gap-2.5 border-b border-foreground/5 p-4",
        // Layouts reserve room for their toggle/close control at the header's
        // inline end, so header content never sits underneath it.
        "pe-[var(--sidebar-header-padding-end,1rem)]",
        className,
      )}
    />
  );
}

// The scrolling part of the sidebar; the header and footer stay in place.
// It scrolls in a ScrollArea, so the links fade out under the header and
// above the footer, with a thin overlay scrollbar.
export function SidebarContent({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <ScrollArea className="flex-1" viewportClassName="overscroll-contain">
      <div
        data-slot="sidebar-content"
        {...props}
        className={cx("flex flex-col gap-8 p-4", className)}
      />
    </ScrollArea>
  );
}

export function SidebarFooter({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      data-slot="sidebar-footer"
      {...props}
      className={cx(
        "flex shrink-0 flex-col gap-2.5 border-t border-foreground/5 p-4",
        className,
      )}
    />
  );
}

// A group of items, optionally named. The label is the group's heading and
// names it for assistive technology (role="group" + aria-labelledby).
export function SidebarGroup({
  label,
  className,
  children,
  ...props
}: Omit<ComponentPropsWithoutRef<"div">, "title"> & {
  label?: ReactNode;
}) {
  const labelId = useId();
  return (
    <div
      {...props}
      data-slot="sidebar-group"
      data-sidebar-group=""
      role="group"
      aria-labelledby={label !== undefined ? labelId : undefined}
      className={cx("flex flex-col", className)}
    >
      {label !== undefined && (
        <h3
          id={labelId}
          className="px-control-2 pb-1 text-xs/6 font-medium text-muted-foreground"
        >
          {label}
        </h3>
      )}
      <div className="flex flex-col gap-0.5">{children}</div>
    </div>
  );
}

// The item's shared look. It fills the sidebar's width, uses the control
// radius and grows to 44px tall on phones (16px text) or 36px from sm up.
const itemClasses = [
  "group/nav-item relative isolate flex w-full min-w-0 items-center gap-3",
  "cursor-default rounded-control px-control-2 text-start font-medium text-foreground select-none",
  "text-base/6 py-[calc(0.625rem*var(--ui-density))]",
  "sm:text-sm/5 sm:py-[calc(0.5rem*var(--ui-density))]",
  "data-active:bg-foreground/5 data-selected:bg-foreground/5",
  "data-focus:focus-ring",
  "[&_[data-slot=icon]]:size-6 [&_[data-slot=icon]]:shrink-0 [&_[data-slot=icon]]:text-muted-foreground",
  "sm:[&_[data-slot=icon]]:size-5",
  "data-hover:[&_[data-slot=icon]]:text-foreground data-popup-open:[&_[data-slot=icon]]:text-foreground data-active:[&_[data-slot=icon]]:text-foreground",
  "data-highlighted:[&_[data-slot=icon]]:text-foreground",
  "data-current:[&_[data-slot=icon]]:text-foreground data-selected:[&_[data-slot=icon]]:text-foreground",
  "*:data-[slot=avatar]:size-7 *:data-[slot=avatar]:-m-0.5 sm:*:data-[slot=avatar]:size-6",
  // Avatars follow the tag radius, as in Navbar, so a pill theme's items hold
  // round avatars rather than squares.
  "[&_[data-slot=avatar]]:rounded-tag [&_[data-slot=avatar-edge]]:rounded-tag",
  "[&>*:last-child:not(:first-child)[data-slot=icon]]:ms-auto",
  "[&>*:last-child:not(:first-child)[data-slot=icon]]:size-5 sm:[&>*:last-child:not(:first-child)[data-slot=icon]]:size-4",
  "[&_[data-slot=nav-item-end]_[data-slot=icon]]:size-5 sm:[&_[data-slot=nav-item-end]_[data-slot=icon]]:size-4",
].join(" ");

// In a group the hover tint is the group's own (a sliding highlight), which
// also holds on an item whose menu is open; alone, the item draws it.
function itemClassName(
  grouped: boolean,
  className?: string,
  indicator: NavIndicator = "line",
) {
  return cx(
    itemClasses,
    !grouped && "data-hover:bg-foreground/5 data-popup-open:bg-foreground/5",
    indicator === "highlight" && currentHighlightForcedColors,
    className,
  );
}

type ItemContentProps = {
  icon?: ReactNode;
  end?: ReactNode;
  children?: ReactNode;
};

function ItemContent({ icon, end, children }: ItemContentProps) {
  return (
    <HitArea>
      {icon}
      {children}
      {end !== undefined && (
        <span
          data-slot="nav-item-end"
          className="ms-auto flex shrink-0 items-center gap-2"
        >
          {end}
        </span>
      )}
    </HitArea>
  );
}

export function SidebarLabel({
  className,
  ...props
}: ComponentPropsWithoutRef<"span">) {
  return (
    <span
      data-slot="sidebar-label"
      {...props}
      className={cx("min-w-0 flex-1 truncate", className)}
    />
  );
}

// Static content on a row's line: a Logo, a line of Text or a UserIdentity
// that isn't a button. It takes a row's inline padding and block padding, so
// it starts where the links' icons and labels start and stands as tall as a
// row with the same content.
export function SidebarInset({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      data-slot="sidebar-inset"
      {...props}
      className={cx(
        "flex min-w-0 items-center gap-3 px-control-2",
        "py-[calc(0.625rem*var(--ui-density))] sm:py-[calc(0.5rem*var(--ui-density))]",
        className,
      )}
    />
  );
}

type SidebarLinkOwnProps = {
  current?: boolean;
  icon?: ReactNode;
  end?: ReactNode;
  className?: string;
  children?: ReactNode;
};
export type SidebarLinkProps = Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  "href" | "className" | "children"
> & {
  href: string;
  reloadDocument?: boolean;
} & SidebarLinkOwnProps;

export function SidebarLink({
  href,
  reloadDocument,
  current = false,
  icon,
  end,
  className,
  children,
  onClick,
  ...props
}: SidebarLinkProps) {
  const highlight = useHighlight();
  const { indicator, idle, resting } = useContext(SidebarIndicatorContext);
  // With the "highlight" indicator the current link holds the highlight
  // whenever no other item does.
  const highlighted =
    highlight.active || (indicator === "highlight" && idle && current);
  const waiting = highlight.last && !resting;
  const close = useCloseSidebar();
  return (
    <Link
      {...props}
      href={href}
      reloadDocument={reloadDocument}
      aria-current={current ? "page" : undefined}
      data-nav-item=""
      data-slot="sidebar-link"
      data-current={current ? "" : undefined}
      data-highlighted={highlight.active ? "" : undefined}
      onPointerEnter={(event) => {
        if (
          event.pointerType === "mouse" &&
          !holdsOpenItem(event.currentTarget)
        )
          highlight.activate();
        props.onPointerEnter?.(event);
      }}
      onFocus={(event) => {
        highlight.activate();
        props.onFocus?.(event);
      }}
      className={itemClassName(highlight.grouped, className, indicator)}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);
        close();
      }}
    >
      {(highlighted || waiting) && (
        <Highlight className="-z-10 bg-foreground/5" visible={!!highlighted} />
      )}
      <ItemContent icon={icon} end={end}>
        {children}
      </ItemContent>
    </Link>
  );
}

export type SidebarButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "className" | "children"
> & {
  selected?: boolean;
  icon?: ReactNode;
  end?: ReactNode;
  className?: string;
  children?: ReactNode;
};

// A button item: menu triggers and actions. Forwarding its ref and props lets
// it be a Base UI render target (MenuTrigger) without extra wiring.
export const SidebarButton = forwardRef<
  HTMLButtonElement,
  SidebarButtonProps
>(function SidebarButton(
  { selected = false, icon, end, className, children, ...props },
  ref,
) {
  const highlight = useHighlight();
  const { resting } = useContext(SidebarIndicatorContext);
  // Base UI passes data-popup-open to a trigger it renders (MenuTrigger
  // as={SidebarButton}); the open item takes the highlight and keeps it.
  const open =
    (props as { "data-popup-open"?: unknown })["data-popup-open"] !==
    undefined;
  const { activate } = highlight;
  // Only on opening: `activate` is a new function every render.
  useLayoutEffect(() => {
    if (open) activate();
  }, [open]);
  const interactive = useInteractive<HTMLButtonElement>({
    onPointerEnter: (event) => {
      if (
        event.pointerType === "mouse" &&
        !holdsOpenItem(event.currentTarget)
      )
        highlight.activate();
      props.onPointerEnter?.(event);
    },
    onPointerLeave: props.onPointerLeave,
    onPointerDown: props.onPointerDown,
    onPointerUp: props.onPointerUp,
    onFocus: (event) => {
      highlight.activate();
      props.onFocus?.(event);
    },
    onBlur: props.onBlur,
  });
  return (
    <button
      {...props}
      {...interactive}
      ref={ref}
      type={props.type ?? "button"}
      data-nav-item=""
      data-slot="sidebar-button"
      data-selected={selected ? "" : undefined}
      data-highlighted={highlight.active ? "" : undefined}
      className={itemClassName(highlight.grouped, className)}
    >
      {(highlight.active || (highlight.last && !resting)) && (
        <Highlight
          className="-z-10 bg-foreground/5"
          visible={highlight.active}
        />
      )}
      <ItemContent icon={icon} end={end}>
        {children}
      </ItemContent>
    </button>
  );
});

export function SidebarSeparator({
  className,
  ...props
}: ComponentPropsWithoutRef<"hr">) {
  return (
    <hr
      data-slot="sidebar-separator"
      {...props}
      className={cx(
        "my-4 h-px w-auto shrink-0 border-0 bg-foreground/5 lg:-mx-4",
        className,
      )}
    />
  );
}

export function SidebarSpacer({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      aria-hidden="true"
      data-slot="sidebar-spacer"
      {...props}
      className={cx("min-h-8 flex-1", className)}
    />
  );
}

const iconItemClasses = [
  "relative flex size-11 shrink-0 cursor-default items-center justify-center",
  "rounded-control text-foreground select-none",
  "sm:size-9",
  "data-hover:bg-foreground/5 data-active:bg-foreground/5 data-focus:focus-ring",
  "[&_[data-slot=icon]]:size-6 [&_[data-slot=icon]]:shrink-0 sm:[&_[data-slot=icon]]:size-5",
].join(" ");

// What the layout says this toggle does: close the mobile panel, or hide/show
// the desktop sidebar. Outside a layout it renders nothing.
export function SidebarToggle({ className }: { className?: string }) {
  const toggle = useContext(SidebarToggleContext);
  if (!toggle) return null;
  const interactive = useInteractive<HTMLButtonElement>({});
  return (
    <button
      {...interactive}
      type="button"
      aria-label={toggle.label}
      data-nav-item=""
      data-slot="sidebar-toggle"
      onClick={toggle.onClick}
      className={cx(iconItemClasses, toggle.className, className)}
    >
      <HitArea>{toggle.icon ?? <Icon name="sidebar" />}</HitArea>
    </button>
  );
}

export type SidebarNavItem = {
  label: ReactNode;
  href: string;
  icon?: ReactNode;
  current?: boolean;
  badge?: ReactNode;
  reloadDocument?: boolean;
};

// Sugar over SidebarGroup + SidebarLink for a simple list of pages.
export function SidebarNav({
  items,
  label,
  className,
}: {
  items: readonly SidebarNavItem[];
  label?: ReactNode;
  className?: string;
}) {
  return (
    <SidebarGroup label={label} className={className}>
      {items.map((item) => (
        <SidebarLink
          key={item.href}
          href={item.href}
          reloadDocument={item.reloadDocument}
          current={item.current}
          icon={item.icon}
          end={item.badge}
        >
          <SidebarLabel>{item.label}</SidebarLabel>
        </SidebarLink>
      ))}
    </SidebarGroup>
  );
}
