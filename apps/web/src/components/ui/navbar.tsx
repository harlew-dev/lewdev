// Source: ui.harlew.com
// Component: navbar
// Version: 0.12.0

import {
  Children,
  Fragment,
  createContext,
  forwardRef,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ComponentPropsWithoutRef,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { LayoutGroup } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { useInteractive } from "@/lib/lewui/interactive";
import { popoverPanel } from "@/lib/lewui/transitions";
import { popupClasses } from "@/components/ui/lewui/control-shell";
import { HitArea } from "@/components/ui/lewui/hit-area";
import {
  NavOverlay,
  currentHighlightForcedColors,
  navbarBarBox,
  useNavSurface,
  type NavIndicator,
} from "@/components/ui/lewui/nav-overlay";
import { Icon } from "@/components/ui/icon";
import { Link } from "@/components/ui/link";
import {
  Highlight,
  HighlightProvider,
  useHighlight,
  useHighlightGroup,
} from "@/components/ui/highlight";
import {
  NavbarCollapseContext,
  NavbarPlacementContext,
  NavbarSlotContext,
  type NavbarCollapseState,
} from "@/components/ui/lewui/navbar-context";
import {
  availableWidth,
  chooseFit,
  collapsibleGroups,
  measureNavbar,
  sameFit,
  type NavbarFit,
  type NavbarMeasure,
} from "@/components/ui/lewui/navbar-fit";

const NavbarGroupedContext = createContext(false);

// How the bar's groups and items mark the current page. Navbar sets it; a
// NavbarGroup may set its own for the items inside it.
const NavbarIndicatorContext = createContext<NavIndicator>("line");

const slotTypes: unknown[] = [NavbarStart, NavbarCenter, NavbarEnd];

// A Navbar containing any of the three slot groups lays out as a grid. The
// check reaches through fragments, which is how a shell commonly groups a
// conditionally rendered slot alongside the others.
function containsSlot(children: ReactNode): boolean {
  return Children.toArray(children).some((child) => {
    if (!isValidElement(child)) return false;
    if (slotTypes.includes(child.type)) return true;
    if (child.type === Fragment) {
      return containsSlot((child.props as { children?: ReactNode }).children);
    }
    return false;
  });
}

// The `hidden` attribute must beat an element's own display class (flex)
// without relying on the app's preflight.
const hiddenWins = "[&[hidden]]:hidden";

// Mutations that cannot change the bar's natural widths: the hover and
// current-page layers, the menu button, and the measuring copy itself. (The
// menu popup is portalled out of the bar.)
const ignoredMutationTarget = `[data-slot="nav-surface"], [data-navbar-measure], [data-navbar-toggle]`;

// Nodes that come and go without changing the content's widths: the parts
// Navbar renders itself (it measures again when the menu button appears),
// and out-of-flow helpers such as Base UI's visually hidden spans beside an
// open trigger.
const ignoredNodes = `[data-navbar-measure], [data-slot="nav-surface"], [data-base-ui-focus-guard], [data-navbar-toggle], [data-slot="navbar-menu-slot"]`;

function changesWidths(record: MutationRecord): boolean {
  const target =
    record.target instanceof Element ? record.target : record.target.parentElement;
  if (!target || target.closest(ignoredMutationTarget)) return false;
  if (record.type !== "childList") return true;
  const nodes = [...record.addedNodes, ...record.removedNodes];
  return !nodes.every(
    (node) =>
      node instanceof HTMLElement &&
      (node.matches(ignoredNodes) ||
        node.style.position === "fixed" ||
        node.style.position === "absolute"),
  );
}

const noneHidden: readonly string[] = [];

// The menu popup's rows share one sliding hover highlight, across every
// hidden group. Navbar holds the group; each hidden group provides it to
// the items it portals into the popup, since they sit under the group in
// React's tree, not under the popup.
type NavbarPanelHighlight = {
  group: ReturnType<typeof useHighlightGroup>;
  layout: string;
};

const NavbarPanelHighlightContext = createContext<NavbarPanelHighlight | null>(
  null,
);

// The popup's divided sections, one per hidden group, which the groups
// portal their items into. It reports them to Navbar whenever it renders,
// so they are found once the popup's portal has mounted.
function NavbarPanelSlots({
  hidden,
  onSlots,
}: {
  hidden: readonly string[];
  onSlots: (slots: Record<string, HTMLElement>) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const next: Record<string, HTMLElement> = {};
    ref.current
      ?.querySelectorAll<HTMLElement>("[data-navbar-panel-slot]")
      .forEach((element) => {
        next[element.dataset.navbarPanelSlot ?? ""] = element;
      });
    onSlots(next);
  });
  useLayoutEffect(() => () => onSlots({}), [onSlots]);
  return (
    <div
      ref={ref}
      className="flex flex-col divide-y divide-foreground/5 dark:divide-foreground/10"
    >
      {hidden.map((id) => (
        <div
          key={id}
          data-navbar-panel-slot={id}
          className="py-1 first:pt-0 last:pb-0"
        />
      ))}
    </div>
  );
}

// Navbar: the top bar. Each group is its own highlight and indicator group,
// so the bar slides only between items of the same group.
//
// The bar measures what fits. A slotted bar keeps the centre group in the
// middle while both sides fit, then moves it away from the wider side. When
// even that runs out, collapsible groups move into a menu that the menu
// button opens: a popup anchored to the button that floats over the page,
// so opening it never moves the content. Groups with a priority go one at a
// time, lowest first, then every collapsible group at once.
export function Navbar({
  indicator = "line",
  collapse = true,
  className,
  style,
  children,
  ...props
}: ComponentPropsWithoutRef<"nav"> & {
  indicator?: NavIndicator;
  collapse?: boolean;
}) {
  const slotted = containsSlot(children);
  const navRef = useRef<HTMLElement>(null);
  const [popup, setPopup] = useState<HTMLDivElement | null>(null);
  const [fit, setFit] = useState<NavbarFit | null>(null);
  const [canCollapse, setCanCollapse] = useState(false);
  const [open, setOpen] = useState(false);
  const [slots, setSlots] = useState<Record<string, HTMLElement>>({});
  const highlight = useHighlightGroup();
  const highlightLayout = useId();
  const clearHighlight = useRef(highlight.setActive);
  clearHighlight.current = highlight.setActive;

  const hidden = fit?.hidden ?? noneHidden;
  const anyHidden = hidden.length > 0;
  const expanded = open && anyHidden;
  const showToggle = collapse && canCollapse;

  // The natural widths, measured on a copy only when they may have changed
  // (content, fonts, the viewport's breakpoints); a resize alone reuses them.
  const measurement = useRef<NavbarMeasure | null>(null);
  const measuredViewport = useRef(0);
  const stage = useRef<number | undefined>(undefined);
  const settings = useRef({ collapse, slotted });
  settings.current = { collapse, slotted };

  const update = useCallback((remeasure: boolean, sync: boolean) => {
    const nav = navRef.current;
    if (!nav) return;
    const available = availableWidth(nav);
    if (!(available > 0)) return;
    const { collapse: collapsing, slotted: isSlotted } = settings.current;
    if (remeasure || !measurement.current) {
      const groups = collapsing ? collapsibleGroups(nav) : [];
      measurement.current =
        isSlotted || groups.length > 0
          ? measureNavbar(nav, isSlotted, groups)
          : {
              slotted: false,
              gap: 0,
              stages: [{ hidden: [], start: 0, center: 0, end: 0, row: 0, toggle: 0 }],
            };
      measuredViewport.current = window.innerWidth;
    }
    const measure = measurement.current;
    const next = chooseFit(measure, available, stage.current);
    stage.current = next.stage;
    const commit = () => {
      setFit((previous) => (sameFit(previous, next) ? previous : next));
      setCanCollapse(measure.stages.length > 1);
      if (next.hidden.length === 0) setOpen(false);
    };
    if (sync) flushSync(commit);
    else commit();
  }, []);

  // Measure before the first paint, and again once the menu button exists,
  // since it takes room in the bar.
  useLayoutEffect(() => {
    update(true, false);
  }, [update, collapse, slotted, showToggle]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remeasureSoon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        update(true, true);
        mutations?.takeRecords();
      });
    };
    const resizes =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            update(false, true);
            // Media queries may have changed the items' sizes: measure again
            // once the viewport settles.
            if (window.innerWidth !== measuredViewport.current) {
              clearTimeout(timer);
              timer = setTimeout(() => update(true, true), 120);
            }
          });
    resizes?.observe(nav);
    // Content changes only: hover and popups change attributes, which this
    // does not watch, and its own layers are ignored.
    const mutations =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver((records) => {
            if (records.some(changesWidths)) remeasureSoon();
          });
    mutations?.observe(nav, { childList: true, characterData: true, subtree: true });
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    fonts?.addEventListener?.("loadingdone", remeasureSoon);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      resizes?.disconnect();
      mutations?.disconnect();
      fonts?.removeEventListener?.("loadingdone", remeasureSoon);
    };
  }, [update]);

  // Each hidden group portals its items into its own section of the popup.
  const reportSlots = useCallback((next: Record<string, HTMLElement>) => {
    setSlots((previous) => {
      const keys = Object.keys(next);
      return keys.length === Object.keys(previous).length &&
        keys.every((key) => previous[key] === next[key])
        ? previous
        : next;
    });
  }, []);

  // A link chosen in the popup closes it, and the pointer leaving it or
  // focus moving out clears the rows' highlight, which fades out on the
  // last row. Native listeners: the items are portalled in, so React's
  // events bubble to their groups in the bar, not to the popup.
  useEffect(() => {
    if (!popup) return;
    const onClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("a[href]")) {
        setOpen(false);
      }
    };
    const onPointerLeave = () => {
      const focused = document.activeElement;
      if (focused === popup || !popup.contains(focused)) {
        clearHighlight.current(null);
      }
    };
    const onFocusOut = (event: globalThis.FocusEvent) => {
      if (!popup.contains(event.relatedTarget as Node | null)) {
        clearHighlight.current(null);
      }
    };
    popup.addEventListener("click", onClick);
    popup.addEventListener("pointerleave", onPointerLeave);
    popup.addEventListener("focusout", onFocusOut);
    return () => {
      popup.removeEventListener("click", onClick);
      popup.removeEventListener("pointerleave", onPointerLeave);
      popup.removeEventListener("focusout", onFocusOut);
    };
  }, [popup]);

  // A closed popup keeps no highlight on a row.
  useEffect(() => {
    if (!expanded) clearHighlight.current(null);
  }, [expanded]);

  const toggle = showToggle ? (
    <BasePopover.Trigger
      render={
        <NavbarButton
          hidden={!anyHidden}
          data-navbar-toggle=""
          aria-label="Menu"
          className={cx("shrink-0", hiddenWins)}
        />
      }
    >
      <Icon name={expanded ? "close" : "menu"} />
    </BasePopover.Trigger>
  ) : null;
  const overflow = !!fit?.overflow;
  const context = useMemo<NavbarCollapseState>(
    () => ({
      collapse,
      hidden,
      slots,
      clipSlots: fit === null || overflow,
      clipGroups: overflow,
    }),
    [collapse, hidden, slots, fit, overflow],
  );
  const { active: highlightActive, last: highlightLast } = highlight;
  const panelHighlight = useMemo<NavbarPanelHighlight>(
    () => ({ group: highlight, layout: highlightLayout }),
    // The group's state is all that changes; its setter always works.
    [highlightActive, highlightLast, highlightLayout],
  );

  // The outer columns' minimums, and the room NavbarEnd leaves the menu
  // button, which shares its grid cell.
  const mins = fit?.mins;
  const toggleRoom =
    slotted && anyHidden && fit
      ? measurement.current?.stages[fit.stage]?.toggle
      : undefined;
  const navStyle: CSSProperties | undefined =
    mins || toggleRoom
      ? ({
          ...style,
          ...(mins && {
            "--navbar-start-min": `${mins[0]}px`,
            "--navbar-end-min": `${mins[1]}px`,
          }),
          ...(toggleRoom && { "--navbar-toggle-room": `${toggleRoom}px` }),
        } as CSSProperties)
      : style;

  return (
    <NavbarIndicatorContext.Provider value={indicator}>
      <NavbarCollapseContext.Provider value={context}>
        <NavbarPanelHighlightContext.Provider value={panelHighlight}>
          <nav
            data-slot="navbar"
            {...props}
            ref={navRef}
            style={navStyle}
            className={cx(
              slotted
                ? "grid w-full min-w-0 grid-cols-[minmax(var(--navbar-start-min,0px),1fr)_auto_minmax(var(--navbar-end-min,0px),1fr)] items-center gap-x-4 py-2.5"
                : "flex w-full min-w-0 items-center gap-x-4 py-2.5",
              className,
            )}
          >
            {children}
            {toggle && (
              <BasePopover.Root
                open={expanded}
                onOpenChange={(next) => setOpen(next)}
              >
                {slotted ? (
                  <div
                    data-slot="navbar-menu-slot"
                    className="col-start-3 row-start-1 flex items-center justify-self-end"
                  >
                    {toggle}
                  </div>
                ) : (
                  toggle
                )}
                {anyHidden && (
                  <BasePopover.Portal keepMounted>
                    <BasePopover.Positioner
                      side="bottom"
                      align="end"
                      sideOffset={8}
                      collisionPadding={16}
                      className="z-(--ui-z-popover) outline-hidden"
                    >
                      <BasePopover.Popup
                        ref={setPopup}
                        data-slot="navbar-panel"
                        data-ui-popover=""
                        aria-label="Menu"
                        // Opened from the keyboard, focus goes to the first
                        // row; from a pointer, to the popup itself, so no row
                        // takes the highlight until the pointer reaches it.
                        initialFocus={(type) =>
                          type === "mouse" || type === "pen" || type === "touch"
                            ? popup
                            : true
                        }
                        className={cx(
                          popoverPanel,
                          popupClasses,
                          "w-80 max-w-[calc(100vw-2rem)] max-h-(--available-height) overflow-y-auto",
                        )}
                      >
                        <NavbarPanelSlots hidden={hidden} onSlots={reportSlots} />
                      </BasePopover.Popup>
                    </BasePopover.Positioner>
                  </BasePopover.Portal>
                )}
              </BasePopover.Root>
            )}
          </nav>
        </NavbarPanelHighlightContext.Provider>
      </NavbarCollapseContext.Provider>
    </NavbarIndicatorContext.Provider>
  );
}

// The three slots share one horizontal band. The outer columns are equal
// fractions of the bar, so the centre group sits in the middle of the bar
// while both sides fit. When one side is wider, Navbar gives its column a
// minimum of its natural width and the centre moves away from it. Until the
// bar is measured (a server render), the outer columns clip what does not
// fit rather than run into the centre, as they do when nothing fits even
// with every collapsible group in the menu.
export function NavbarStart({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  const nav = useContext(NavbarCollapseContext);
  return (
    <div
      data-slot="navbar-start"
      {...props}
      className={cx(
        "col-start-1 row-start-1 flex min-w-0 items-center gap-3 justify-self-start",
        nav?.clipSlots && "max-w-full overflow-x-clip",
        className,
      )}
    >
      <NavbarSlotContext.Provider value="start">{children}</NavbarSlotContext.Provider>
    </div>
  );
}

export function NavbarCenter({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  const nav = useContext(NavbarCollapseContext);
  return (
    <div
      data-slot="navbar-center"
      {...props}
      className={cx(
        "col-start-2 row-start-1 flex min-w-0 items-center gap-3 justify-self-center",
        nav?.clipSlots && "max-w-full overflow-x-clip",
        className,
      )}
    >
      <NavbarSlotContext.Provider value="center">{children}</NavbarSlotContext.Provider>
    </div>
  );
}

// The menu button, when the bar shows one, shares the end column: the end
// group leaves it room (--navbar-toggle-room), and never clips it.
export function NavbarEnd({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  const nav = useContext(NavbarCollapseContext);
  return (
    <div
      data-slot="navbar-end"
      {...props}
      className={cx(
        "col-start-3 row-start-1 flex min-w-0 items-center gap-3 justify-self-end",
        "me-[var(--navbar-toggle-room,0px)]",
        nav?.clipSlots &&
          "max-w-[calc(100%-var(--navbar-toggle-room,0px))] overflow-x-clip",
        className,
      )}
    >
      <NavbarSlotContext.Provider value="end">{children}</NavbarSlotContext.Provider>
    </div>
  );
}

type NavbarGroupProps = ComponentPropsWithoutRef<"div"> & {
  indicator?: NavIndicator;
  collapsible?: boolean;
  priority?: number;
};

// A row of related items. Its hover tint and current-page bar move only
// within the group. With the "highlight" indicator the hover tint rests on
// the current item instead of a bar.
//
// A collapsible group moves into the bar's menu when the bar runs out of
// room: in the bar it is hidden, and its items render again in the menu
// popup, as full-width rows that share the popup's sliding highlight.
export function NavbarGroup(props: NavbarGroupProps) {
  const placement = useContext(NavbarPlacementContext);
  return placement === "panel" ? (
    <NavbarPanelGroup {...props} />
  ) : (
    <NavbarBarGroup {...props} />
  );
}

function NavbarPanelGroup({ children }: NavbarGroupProps) {
  return (
    <div data-slot="navbar-panel-group" className="flex flex-col gap-0.5">
      {children}
    </div>
  );
}

function NavbarBarGroup({
  indicator: ownIndicator,
  collapsible,
  priority,
  className,
  children,
  onPointerOver,
  onPointerLeave,
  ...props
}: NavbarGroupProps) {
  const inherited = useContext(NavbarIndicatorContext);
  const indicator = ownIndicator ?? inherited;
  const nav = useContext(NavbarCollapseContext);
  const slot = useContext(NavbarSlotContext);
  const id = useId();
  const { containerRef, current, hover, hoverVisible, setHovered } =
    useNavSurface<HTMLDivElement>(navbarBarBox, indicator);
  const canCollapse =
    !!nav?.collapse &&
    (collapsible ?? (priority !== undefined || slot === "center"));
  const collapsed = canCollapse && !!nav?.hidden.includes(id);
  const panelSlot = collapsed ? nav?.slots[id] : undefined;
  const panelHighlight = useContext(NavbarPanelHighlightContext);

  function trackHover(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== "mouse") {
      setHovered(null);
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) return;
    const item = target.closest<HTMLElement>("[data-nav-item]");
    // The gap between two items keeps the last one's highlight, so it slides
    // on to the next item rather than going out and coming back.
    if (!item) return;
    if (item.closest("[data-navbar-group]") !== event.currentTarget) {
      setHovered(null);
      return;
    }
    setHovered(item);
  }

  return (
    <NavbarIndicatorContext.Provider value={indicator}>
      <NavbarGroupedContext.Provider value={true}>
        <div
          {...props}
          ref={containerRef}
          hidden={collapsed || undefined}
          data-slot="navbar-group"
          data-navbar-group=""
          data-navbar-collapsible={canCollapse ? "" : undefined}
          data-navbar-collapsed={collapsed ? "" : undefined}
          data-navbar-group-id={canCollapse ? id : undefined}
          data-navbar-priority={canCollapse ? priority : undefined}
          onPointerOver={(event) => {
            trackHover(event);
            onPointerOver?.(event);
          }}
          onPointerLeave={(event) => {
            setHovered(null);
            onPointerLeave?.(event);
          }}
          className={cx(
            "relative isolate flex min-w-0 items-center gap-3",
            nav?.clipGroups && "overflow-x-clip",
            hiddenWins,
            className,
          )}
        >
          <NavOverlay
            current={current}
            hover={hover}
            hoverVisible={hoverVisible}
          />
          {children}
        </div>
      </NavbarGroupedContext.Provider>
      {panelSlot &&
        createPortal(
          <NavbarPlacementContext.Provider value="panel">
            {panelHighlight ? (
              <HighlightProvider value={panelHighlight.group}>
                <LayoutGroup id={panelHighlight.layout}>
                  <NavbarPanelGroup>{children}</NavbarPanelGroup>
                </LayoutGroup>
              </HighlightProvider>
            ) : (
              <NavbarPanelGroup>{children}</NavbarPanelGroup>
            )}
          </NavbarPlacementContext.Provider>,
          panelSlot,
        )}
    </NavbarIndicatorContext.Provider>
  );
}

export function NavbarSpacer({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  const placement = useContext(NavbarPlacementContext);
  if (placement === "panel") return null;
  return (
    <div
      aria-hidden="true"
      data-slot="navbar-spacer"
      {...props}
      className={cx("-ms-4 min-w-0 flex-1", className)}
    />
  );
}

// A separator before a group the bar has hidden hides with it.
export function NavbarSeparator({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  const placement = useContext(NavbarPlacementContext);
  if (placement === "panel") return null;
  return (
    <div
      aria-hidden="true"
      data-slot="navbar-separator"
      {...props}
      className={cx(
        "h-6 w-px shrink-0 bg-foreground/10 [&:has(+[data-navbar-collapsed])]:hidden",
        className,
      )}
    />
  );
}

const itemClasses = [
  "group/nav-item relative flex min-w-0 max-w-full shrink items-center gap-3",
  "cursor-default rounded-control px-control-2 text-start font-medium text-foreground select-none",
  "text-base/6 py-[calc(0.5rem*var(--ui-density))]",
  "sm:text-sm/5",
  "data-active:bg-foreground/5 data-selected:bg-foreground/5",
  "data-focus:focus-ring",
  "[&_[data-slot=icon]]:size-6 [&_[data-slot=icon]]:shrink-0 [&_[data-slot=icon]]:text-muted-foreground",
  "sm:[&_[data-slot=icon]]:size-5",
  "data-hover:[&_[data-slot=icon]]:text-foreground data-popup-open:[&_[data-slot=icon]]:text-foreground data-active:[&_[data-slot=icon]]:text-foreground",
  "data-current:[&_[data-slot=icon]]:text-foreground data-selected:[&_[data-slot=icon]]:text-foreground",
  "*:data-[slot=avatar]:size-7 *:data-[slot=avatar]:-m-0.5 sm:*:data-[slot=avatar]:size-6",
  "[&_[data-slot=avatar]]:rounded-tag [&_[data-slot=avatar-edge]]:rounded-tag",
  "[&>*:last-child:not(:first-child)[data-slot=icon]]:ms-auto",
  "[&>*:last-child:not(:first-child)[data-slot=icon]]:size-5 sm:[&>*:last-child:not(:first-child)[data-slot=icon]]:size-4",
  "[&_[data-slot=nav-item-end]_[data-slot=icon]]:size-5 sm:[&_[data-slot=nav-item-end]_[data-slot=icon]]:size-4",
].join(" ");

// In a group the hover tint is the group's own (a sliding highlight), which
// also holds on an item whose menu is open, and with the "highlight"
// indicator rests on the current item; alone, the item draws it, and the
// current item keeps it.
function itemClassName(
  grouped: boolean,
  indicator: NavIndicator,
  className?: string,
) {
  const highlight = indicator === "highlight";
  return cx(
    itemClasses,
    !grouped && "data-hover:bg-foreground/5 data-popup-open:bg-foreground/5",
    !grouped && highlight && "data-current:bg-foreground/5",
    highlight && currentHighlightForcedColors,
    className,
  );
}

// In the menu popup an item is a full-width row (the popup's group
// stretches it) rounded as a popup row. The hover tint is the popup's
// sliding highlight, and the current item keeps a tint, as with the
// "highlight" indicator; while the highlight is on it, the highlight is the
// tint.
function panelItemClassName(grouped: boolean, className?: string) {
  return cx(
    itemClasses,
    "isolate rounded-item data-current:not-data-highlighted:bg-foreground/5",
    !grouped && "data-hover:bg-foreground/5",
    currentHighlightForcedColors,
    className,
  );
}

type RowHandlers<T> = {
  onPointerEnter?: (event: PointerEvent<T>) => void;
  onFocus?: (event: FocusEvent<T>) => void;
};

// An item's class, and in the menu popup its part in the popup's sliding
// highlight: it takes the highlight on mouse hover and on focus, and draws
// it (or holds it faded out, as the last row to have it).
function useItem<T extends HTMLElement>(
  className: string | undefined,
  { onPointerEnter, onFocus }: RowHandlers<T>,
) {
  const grouped = useContext(NavbarGroupedContext);
  const indicator = useContext(NavbarIndicatorContext);
  const placement = useContext(NavbarPlacementContext);
  const highlight = useHighlight();
  if (placement !== "panel") {
    return {
      className: itemClassName(grouped, indicator, className),
      handlers: { onPointerEnter, onFocus },
      highlighted: undefined,
      highlightLayer: null,
    };
  }
  return {
    className: panelItemClassName(highlight.grouped, className),
    handlers: {
      onPointerEnter(event: PointerEvent<T>) {
        if (event.pointerType === "mouse") highlight.activate();
        onPointerEnter?.(event);
      },
      onFocus(event: FocusEvent<T>) {
        highlight.activate();
        onFocus?.(event);
      },
    },
    highlighted: highlight.active ? "" : undefined,
    highlightLayer:
      highlight.active || highlight.last ? (
        <Highlight className="-z-10 bg-foreground/5" visible={highlight.active} />
      ) : null,
  };
}

function ItemContent({
  icon,
  end,
  children,
}: {
  icon?: ReactNode;
  end?: ReactNode;
  children?: ReactNode;
}) {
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

export function NavbarLabel({
  className,
  ...props
}: ComponentPropsWithoutRef<"span">) {
  return (
    <span
      data-slot="navbar-label"
      {...props}
      className={cx("min-w-0 truncate", className)}
    />
  );
}

// In the menu popup an icon-only item, named by its aria-label, shows that
// label as text after its icon: a bare icon in a full-width row reads as
// nothing. The visible text then names it.
function usePanelLabel(ariaLabel: string | undefined) {
  const placement = useContext(NavbarPlacementContext);
  return placement === "panel" && ariaLabel ? ariaLabel : undefined;
}

export type NavbarLinkProps = Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  "href" | "className" | "children"
> & {
  href: string;
  reloadDocument?: boolean;
  current?: boolean;
  icon?: ReactNode;
  className?: string;
  children?: ReactNode;
};

export const NavbarLink = forwardRef<HTMLAnchorElement, NavbarLinkProps>(
  function NavbarLink(
    {
      href,
      reloadDocument,
      current = false,
      icon,
      className,
      children,
      ...props
    },
    ref,
  ) {
    const item = useItem(className, props);
    const shownLabel = usePanelLabel(props["aria-label"]);
    return (
      <Link
        {...props}
        {...item.handlers}
        ref={ref}
        href={href}
        reloadDocument={reloadDocument}
        aria-label={shownLabel ? undefined : props["aria-label"]}
        aria-current={current ? "page" : undefined}
        data-nav-item=""
        data-slot="navbar-link"
        data-current={current ? "" : undefined}
        data-highlighted={item.highlighted}
        className={item.className}
      >
        <ItemContent icon={icon}>
          {children}
          {shownLabel && <NavbarLabel>{shownLabel}</NavbarLabel>}
        </ItemContent>
        {item.highlightLayer}
      </Link>
    );
  },
);

export type NavbarButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "className" | "children"
> & {
  selected?: boolean;
  icon?: ReactNode;
  className?: string;
  children?: ReactNode;
};

export const NavbarButton = forwardRef<
  HTMLButtonElement,
  NavbarButtonProps
>(function NavbarButton(
  { selected = false, icon, className, children, ...props },
  ref,
) {
  const item = useItem(className, props);
  const interactive = useInteractive<HTMLButtonElement>({
    ...props,
    ...item.handlers,
  });
  const shownLabel = usePanelLabel(props["aria-label"]);
  return (
    <button
      {...props}
      {...interactive}
      ref={ref}
      type={props.type ?? "button"}
      aria-label={shownLabel ? undefined : props["aria-label"]}
      data-nav-item=""
      data-slot="navbar-button"
      data-selected={selected ? "" : undefined}
      data-highlighted={item.highlighted}
      className={item.className}
    >
      <ItemContent icon={icon}>
        {children}
        {shownLabel && <NavbarLabel>{shownLabel}</NavbarLabel>}
      </ItemContent>
      {item.highlightLayer}
    </button>
  );
});
