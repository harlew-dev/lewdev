// Source: ui.harlew.com
// Component: menu
// Version: 0.12.0

import {
  Children,
  createContext,
  forwardRef,
  isValidElement,
  useContext,
  useId,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ElementType,
  type ReactElement,
  type ReactNode,
} from "react";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { LayoutGroup } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { popoverExit, popoverPanel } from "@/lib/lewui/transitions";
import {
  popupClasses,
  optionClasses,
} from "@/components/ui/lewui/control-shell";
import { Button, type ButtonVariant } from "@/components/ui/button";
import { Highlight } from "@/components/ui/highlight";
import {
  PinnedHighlightGroupProvider,
  usePinnedHighlight,
  usePinnedHighlightGroup,
} from "@/components/ui/lewui/pinned-highlight";
import { SubmenuContext, submenuPlacement } from "@/components/ui/lewui/submenu";
import { Icon } from "@/components/ui/icon";
import { Link } from "@/components/ui/link";

type MenuContextValue = {
  popup: React.RefObject<HTMLDivElement | null>;
  // A freshly opened menu with no selected item shows no highlight until the
  // pointer or an arrow key reaches a row. Base UI focuses the first item on
  // open, so the row styles read this as well as Base UI's state.
  allowHighlight: boolean;
  setAllowHighlight: (allowed: boolean) => void;
};
const MenuContext = createContext<MenuContextValue | null>(null);

type BaseMenuProps = ComponentPropsWithoutRef<typeof BaseMenu.Root>;
// The menu root. Opening deferred focuses the item marked `selected`, or the
// menu surface itself when none is.
export function Menu({ children, onOpenChange, ...props }: BaseMenuProps) {
  const popup = useRef<HTMLDivElement>(null);
  const [allowHighlight, setAllowHighlight] = useState(false);
  return (
    <MenuContext.Provider value={{ popup, allowHighlight, setAllowHighlight }}>
      <BaseMenu.Root
        {...props}
        onOpenChange={(open, details) => {
          onOpenChange?.(open, details);
          if (!open) {
            setAllowHighlight(false);
            return;
          }
          // After Base UI's own initial focus.
          window.setTimeout(() => {
            const surface = popup.current;
            if (!surface) return;
            const selected = surface.querySelector<HTMLElement>(
              "[data-menu-selected]",
            );
            const list = surface.querySelector<HTMLElement>('[role="menu"]');
            setAllowHighlight(Boolean(selected));
            (selected ?? list ?? surface).focus();
          }, 0);
        }}
      >
        {children}
      </BaseMenu.Root>
    </MenuContext.Provider>
  );
}

const anchors = {
  bottom: ["bottom", "center"],
  "bottom start": ["bottom", "start"],
  "bottom end": ["bottom", "end"],
  top: ["top", "center"],
  "top start": ["top", "start"],
  "top end": ["top", "end"],
  left: ["left", "center"],
  "left start": ["left", "start"],
  "left end": ["left", "end"],
  right: ["right", "center"],
  "right start": ["right", "start"],
  "right end": ["right", "end"],
} as const;

type Anchor = keyof typeof anchors;
export type MenuPopupWidth = "auto" | "trigger";
export type MenuPopupMinWidth = "trigger" | "sm" | "md" | "lg";
const popupWidths: Record<MenuPopupWidth, string | undefined> = {
  auto: undefined,
  trigger: "w-(--anchor-width)",
};
const popupMinWidths: Record<MenuPopupMinWidth, string> = {
  trigger: "min-w-(--anchor-width)",
  sm: "min-w-48",
  md: "min-w-56",
  lg: "min-w-64",
};
type MenuPopupProps = Omit<
  ComponentPropsWithoutRef<typeof BaseMenu.Popup>,
  "children"
> & {
  anchor?: Anchor;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  // `auto` fits the items; `trigger` is exactly the trigger's width, for a
  // full-width trigger such as an account switcher.
  width?: MenuPopupWidth;
  // A floor under the width: the trigger's width, or 12, 14 or 16rem.
  minWidth?: MenuPopupMinWidth;
  className?: string;
  children?: ReactNode;
};
// The menu panel: a portal, positioned by Base UI and styled as the shared
// popup. `anchor` is the space-separated placement; `side`/`align` are the
// Base UI props for anything it does not cover. A submenu's panel opens
// beside its row, at the inline end, unless `anchor` or `side` is given.
export function MenuPopup({
  anchor,
  side,
  align,
  width = "auto",
  minWidth,
  className,
  children,
  onPointerLeave,
  onPointerMove,
  onKeyDown,
  ...props
}: MenuPopupProps) {
  const context = useContext(MenuContext);
  const pinned = usePinnedHighlightGroup();
  const layout = useId();
  const submenu = useContext(SubmenuContext);
  const [anchorSide, anchorAlign] = anchors[anchor ?? "bottom"];
  const placement =
    submenu && anchor === undefined && side === undefined
      ? { ...submenuPlacement, align: align ?? submenuPlacement.align }
      : { side: side ?? anchorSide, align: align ?? anchorAlign, sideOffset: 8 };
  const allow = () => {
    if (context && !context.allowHighlight) context.setAllowHighlight(true);
  };
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        {...placement}
        className="z-(--ui-z-popover) outline-hidden"
      >
        <BaseMenu.Popup
          {...props}
          // Base UI supports this but omits it from MenuPopupProps. Leaving
          // initial focus to us keeps the surface unhighlighted when no item
          // is selected.
          // @ts-expect-error initialFocus is supported at runtime
          initialFocus={() => {
            const list = context?.popup.current?.querySelector<HTMLElement>(
              '[role="menu"]',
            );
            return list ?? false;
          }}
          ref={(node) => {
            if (context) context.popup.current = node;
          }}
          tabIndex={-1}
          data-ui-popover=""
          onPointerEnter={() => pinned.setPointerInside(true)}
          onPointerMove={(event) => {
            allow();
            pinned.setPointerInside(true);
            onPointerMove?.(event);
          }}
          onKeyDown={(event) => {
            allow();
            onKeyDown?.(event);
          }}
          // Capture runs before Base UI's list navigation stops the event on
          // a row, so a keyboard highlight lifts the open-state suppression
          // even when the row handles the key itself. A keydown also hands the
          // highlight back from the pointer, so it moves with the keyboard.
          onKeyDownCapture={() => {
            allow();
            pinned.clear();
          }}
          onPointerLeave={(event) => {
            onPointerLeave?.(event);
            pinned.setPointerInside(false);
            pinned.clear();
            if (event.pointerType !== "mouse") return;
            const surface = event.currentTarget;
            const selected = surface.querySelector<HTMLElement>(
              "[data-menu-selected]",
            );
            const list = surface.querySelector<HTMLElement>('[role="menu"]');
            (selected ?? list ?? surface).focus();
          }}
          className={cx(
            popoverPanel,
            popupClasses,
            // Rows carry spacing on their leading and trailing slots so
            // the first track collapses when no row has an icon or avatar.
            "grid max-h-(--available-height) grid-cols-[auto_minmax(0,1fr)_auto] items-center overflow-y-auto",
            popupWidths[width],
            minWidth && popupMinWidths[minWidth],
            className,
          )}
        >
          <PinnedHighlightGroupProvider group={pinned}>
            <LayoutGroup id={layout}>
              <BaseMenu.List className="col-span-full grid grid-cols-subgrid items-center">
                <SubmenuContext.Provider value={false}>
                  {children}
                </SubmenuContext.Provider>
              </BaseMenu.List>
            </LayoutGroup>
          </PinnedHighlightGroupProvider>
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

type MenuTriggerOwnProps = {
  // A Button by default, or an element that forwards its ref and props
  // (a SidebarButton, NavbarButton, or an avatar button).
  as?: ElementType;
  // The Base UI spelling of the same thing.
  render?: ReactElement;
  variant?: ButtonVariant;
  // Passed to a Sidebar/Navbar item: the menu holds the current page.
  selected?: boolean;
  // Fills its container's width, its content at the start and a trailing
  // icon (a chevron) at the end, as Button's `fullWidth`.
  fullWidth?: boolean;
  className?: string;
  children?: ReactNode;
};
export type MenuTriggerProps = Omit<
  ComponentPropsWithoutRef<typeof BaseMenu.Trigger>,
  "render" | "children" | "className"
> &
  MenuTriggerOwnProps;
// A full-width trigger: the button and its content span fill the row, the
// content starts at the start, and a trailing icon is pushed to the end.
const fullWidthClasses = [
  "w-full shrink justify-start",
  "[&>[data-slot=button-content]]:min-w-0 [&>[data-slot=button-content]]:flex-1 [&>[data-slot=button-content]]:justify-start",
  "[&>[data-slot=button-content]>[data-slot=icon]:last-child:not(:first-child)]:ms-auto",
].join(" ");

// The menu's trigger. Give it an aria-label when it is an icon alone.
export const MenuTrigger = forwardRef<HTMLButtonElement, MenuTriggerProps>(
  function MenuTrigger(
    {
      as,
      render,
      variant = "primary",
      selected,
      fullWidth = false,
      className: classNameProp,
      children,
      ...props
    },
    ref,
  ) {
    const className = fullWidth
      ? cx(as ? "w-full" : fullWidthClasses, classNameProp)
      : classNameProp;
    if (as) {
      const Component = as;
      return (
        <BaseMenu.Trigger
          {...props}
          ref={ref}
          data-full-width={fullWidth ? "" : undefined}
          render={<Component selected={selected} className={className} />}
        >
          {children}
        </BaseMenu.Trigger>
      );
    }
    if (render) {
      return (
        <BaseMenu.Trigger {...props} ref={ref as never} render={render}>
          {children}
        </BaseMenu.Trigger>
      );
    }
    return (
      <BaseMenu.Trigger
        {...props}
        ref={ref}
        data-full-width={fullWidth ? "" : undefined}
        render={<Button variant={variant} className={className} />}
      >
        {children}
      </BaseMenu.Trigger>
    );
  },
);

type MenuItemOwnProps = {
  children?: ReactNode;
  onClick?: () => void;
  variant?: "default" | "danger";
  // The current page: the menu opens with this item focused.
  selected?: boolean;
  className?: string;
};
type MenuButtonItemProps = MenuItemOwnProps & {
  href?: undefined;
  reloadDocument?: never;
  disabled?: boolean;
  keepOpen?: boolean;
};
type MenuLinkItemProps = MenuItemOwnProps & {
  href: string;
  reloadDocument?: boolean;
  disabled?: never;
  keepOpen?: never;
};
export type MenuItemProps = (MenuButtonItemProps | MenuLinkItemProps) &
  Pick<ComponentPropsWithoutRef<"a">, "aria-current">;
// A menu row. Buttons close the menu and run `onClick` after the exit, once
// focus is back on the trigger; `keepOpen` runs it at once. Links navigate
// through LinkProvider.
export function MenuItem(props: MenuItemProps) {
  const {
    children,
    onClick,
    variant = "default",
    selected,
    className,
    ...rest
  } = props;
  const menuContext = useContext(MenuContext);
  const highlightAllowed = menuContext?.allowHighlight ?? true;
  const pinned = usePinnedHighlight(useId());
  const list = Children.toArray(children);
  const hasLabel = list.some(
    (child) => isValidElement(child) && child.type === MenuItemLabel,
  );
  const isSecondLine = (child: ReactNode) =>
    isValidElement(child) &&
    (child.type === MenuItemDescription || child.type === MenuShortcut);
  const hasSecondLine = list.some(isSecondLine);
  const content = hasLabel ? (
    children
  ) : hasSecondLine ? (
    <>
      <MenuItemLabel>
        {list.filter((child) => !isSecondLine(child))}
      </MenuItemLabel>
      {list.filter(isSecondLine)}
    </>
  ) : list.length === 1 &&
    (typeof list[0] === "string" || typeof list[0] === "number") ? (
    <MenuItemLabel>{children}</MenuItemLabel>
  ) : (
    children
  );
  const classes = cx(
    optionClasses,
    "col-span-full grid grid-cols-subgrid gap-x-0 rounded-item",
    "ps-3.5 pe-3.5 sm:ps-3 sm:pe-3",
    "group/menu-item",
    "*:data-[slot=icon]:-ms-0.5 *:data-[slot=icon]:me-2 *:data-[slot=icon]:size-5 sm:*:data-[slot=icon]:size-4",
    "*:data-[slot=avatar]:-ms-1 *:data-[slot=avatar]:me-2 *:data-[slot=avatar]:size-6 sm:*:data-[slot=avatar]:size-5",
    "data-highlighted:*:data-[slot=icon]:text-accent-foreground",
    "data-[variant=danger]:text-danger-600 dark:data-[variant=danger]:text-danger-400",
    "data-[variant=danger]:*:data-[slot=icon]:text-danger-500 dark:data-[variant=danger]:*:data-[slot=icon]:text-danger-400",
    className,
  );
  const run = () => {
    if (!onClick) return;
    if (rest.href === undefined && rest.keepOpen) onClick();
    else window.setTimeout(onClick, popoverExit + 50);
  };
  if (rest.href !== undefined) {
    const { href, reloadDocument, ...linkProps } = rest;
    return (
      <BaseMenu.LinkItem
        {...linkProps}
        closeOnClick
        render={(itemProps, state) => {
          const {
            "data-highlighted": _ignored,
            ...linkElementProps
          } = itemProps as typeof itemProps & {
            "data-highlighted"?: string;
          };
          const highlighted =
            (state.highlighted && highlightAllowed) || pinned.active;
          return (
            <Link
              {...linkElementProps}
              href={href}
              reloadDocument={reloadDocument}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") pinned.pin();
                linkElementProps.onPointerEnter?.(event);
              }}
              data-slot="menu-item"
              data-variant={variant}
              data-menu-selected={selected ? "" : undefined}
              data-highlighted={highlighted ? "" : undefined}
              aria-current={linkProps["aria-current"]}
              className={classes}
            >
              {highlighted && <Highlight className="-z-10 bg-accent" />}
              {content}
            </Link>
          );
        }}
      />
    );
  }
  const { disabled, keepOpen, ...buttonProps } = rest;
  return (
    <BaseMenu.Item
      {...buttonProps}
      closeOnClick={!keepOpen}
      disabled={disabled}
      onClick={() => {
        if (disabled) return;
        run();
      }}
      render={(itemProps, state) => {
        const { "data-highlighted": _ignored, ...elementProps } =
          itemProps as typeof itemProps & { "data-highlighted"?: string };
        const highlighted =
          (state.highlighted && highlightAllowed) || pinned.active;
        return (
          <div
            {...elementProps}
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse") pinned.pin();
              elementProps.onPointerEnter?.(event);
            }}
            data-slot="menu-item"
            data-variant={variant}
            data-menu-selected={selected ? "" : undefined}
            data-highlighted={highlighted ? "" : undefined}
            className={classes}
          >
            {highlighted && <Highlight className="-z-10 bg-accent" />}
            {content}
          </div>
        );
      }}
    />
  );
}

// A submenu: its trigger is a menu row with the same label, highlight and
// keyboard behaviour as an item, and its popup reuses MenuPopup.
export function MenuSubmenu({
  children,
  ...props
}: ComponentPropsWithoutRef<typeof BaseMenu.SubmenuRoot>) {
  return (
    <BaseMenu.SubmenuRoot {...props}>
      <SubmenuContext.Provider value>{children}</SubmenuContext.Provider>
    </BaseMenu.SubmenuRoot>
  );
}

type MenuSubmenuTriggerProps = Omit<
  ComponentPropsWithoutRef<typeof BaseMenu.SubmenuTrigger>,
  "className" | "children"
> & {
  children?: ReactNode;
  variant?: "default" | "danger";
  className?: string;
};
export function MenuSubmenuTrigger({
  children,
  variant = "default",
  className,
  ...props
}: MenuSubmenuTriggerProps) {
  const menuContext = useContext(MenuContext);
  const pinned = usePinnedHighlight(useId());
  const list = Children.toArray(children);
  const hasLabel = list.some(
    (child) => isValidElement(child) && child.type === MenuItemLabel,
  );
  const isSecondLine = (child: ReactNode) =>
    isValidElement(child) &&
    (child.type === MenuItemDescription || child.type === MenuShortcut);
  const content = hasLabel ? (
    children
  ) : list.some(isSecondLine) ? (
    <>
      <MenuItemLabel>
        {list.filter((child) => !isSecondLine(child))}
      </MenuItemLabel>
      {list.filter(isSecondLine)}
    </>
  ) : list.length === 1 &&
    (typeof list[0] === "string" || typeof list[0] === "number") ? (
    <MenuItemLabel>{children}</MenuItemLabel>
  ) : (
    children
  );
  return (
    <BaseMenu.SubmenuTrigger
      {...props}
      render={(triggerProps, state) => {
        const { "data-highlighted": _ignored, ...elementProps } =
          triggerProps as typeof triggerProps & {
            "data-highlighted"?: string;
          };
        const highlighted =
          (state.highlighted && (menuContext?.allowHighlight ?? true)) ||
          pinned.active;
        return (
          <div
            {...elementProps}
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse") pinned.pin();
              elementProps.onPointerEnter?.(event);
            }}
            data-slot="menu-submenu-trigger"
            data-variant={variant}
            data-highlighted={highlighted ? "" : undefined}
            className={cx(
              optionClasses,
              "col-span-full grid grid-cols-subgrid gap-x-0 rounded-item",
              "ps-3.5 pe-3.5 sm:ps-3 sm:pe-3",
              "group/menu-item",
              "*:data-[slot=icon]:-ms-0.5 *:data-[slot=icon]:me-2 *:data-[slot=icon]:size-5 sm:*:data-[slot=icon]:size-4",
              "*:data-[slot=avatar]:-ms-1 *:data-[slot=avatar]:me-2 *:data-[slot=avatar]:size-6 sm:*:data-[slot=avatar]:size-5",
              "data-highlighted:*:data-[slot=icon]:text-accent-foreground",
              "data-popup-open:bg-accent data-popup-open:text-accent-foreground",
              "data-[variant=danger]:text-danger-600 dark:data-[variant=danger]:text-danger-400",
              "data-[variant=danger]:*:data-[slot=icon]:text-danger-500 dark:data-[variant=danger]:*:data-[slot=icon]:text-danger-400",
              className,
            )}
          >
            {highlighted && <Highlight className="-z-10 bg-accent" />}
            {content}
            <span
              aria-hidden="true"
              data-slot="menu-submenu-chevron"
              className="col-start-3 row-start-1 ms-8 justify-self-end text-muted-foreground group-data-[highlighted]/menu-item:text-accent-foreground"
            >
              <Icon name="chevron-right" className="size-4 rtl:-scale-x-100" />
            </span>
          </div>
        );
      }}
    />
  );
}

export function MenuHeader({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      data-slot="menu-header"
      {...props}
      className={cx(
        "col-span-full flex flex-col gap-0.5 px-3.5 pt-2.5 pb-1 sm:px-3",
        className,
      )}
    />
  );
}
export function MenuItemLabel({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      data-slot="menu-item-label"
      {...props}
      className={cx("col-start-2 min-w-0 truncate", className)}
    />
  );
}
export function MenuItemDescription({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      data-slot="menu-item-description"
      {...props}
      className={cx(
        "col-start-2 text-sm/5 text-muted-foreground sm:text-xs/5",
        className,
      )}
    />
  );
}
export function MenuGroup({
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<typeof BaseMenu.Group>, "className"> & {
  className?: string;
}) {
  return (
    <BaseMenu.Group
      {...props}
      className={cx(
        "col-span-full grid grid-cols-subgrid items-center",
        className,
      )}
    />
  );
}
export function MenuGroupLabel({
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<typeof BaseMenu.GroupLabel>, "className"> & {
  className?: string;
}) {
  return (
    <BaseMenu.GroupLabel
      {...props}
      className={cx(
        "col-span-full px-3.5 py-2 text-sm/5 font-medium text-muted-foreground sm:px-3 sm:text-xs/5",
        className,
      )}
    />
  );
}
export function MenuSeparator({
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<typeof BaseMenu.Separator>, "className"> & {
  className?: string;
}) {
  return (
    <BaseMenu.Separator
      {...props}
      className={cx(
        "col-span-full mx-3.5 my-1 h-px bg-foreground/5 dark:bg-foreground/10 forced-colors:bg-[CanvasText] sm:mx-3",
        className,
      )}
    />
  );
}
export function MenuShortcut({
  className,
  ...props
}: ComponentPropsWithoutRef<"span">) {
  return (
    <span
      aria-hidden="true"
      data-slot="menu-shortcut"
      {...props}
      className={cx(
        "col-start-3 row-start-1 ms-8 justify-self-end text-xs/5 text-muted-foreground group-data-[highlighted]/menu-item:text-accent-foreground",
        className,
      )}
    />
  );
}
