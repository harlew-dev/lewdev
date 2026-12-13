// Source: ui.harlew.com
// Component: navbar-menu
// Version: 0.12.0

import {
  Children,
  isValidElement,
  useContext,
  useId,
  type ComponentPropsWithoutRef,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { NavigationMenu as BaseNavigationMenu } from "@base-ui/react/navigation-menu";
import { LayoutGroup } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { popoverPanel } from "@/lib/lewui/transitions";
import { popupClasses } from "@/components/ui/lewui/control-shell";
import { Icon } from "@/components/ui/icon";
import { Link } from "@/components/ui/link";
import {
  Highlight,
  HighlightProvider,
  useHighlight,
  useHighlightGroup,
} from "@/components/ui/highlight";
import {
  NavbarButton,
  NavbarLabel,
  NavbarLink,
} from "@/components/ui/navbar";
import { NavbarPlacementContext } from "@/components/ui/lewui/navbar-context";

// NavbarMenu: a navbar item that opens a panel of links. It is Base UI's
// navigation menu with the navbar's item styles and a popup shared by the
// Menu component: hover or ArrowDown opens it, and with an href the item
// label still navigates to its page.
//
// The parts sit inside one root so a shell with several menus gets one popup
// and one set of positioning and focus guards.

type NavbarMenuProps = Omit<
  ComponentPropsWithoutRef<typeof BaseNavigationMenu.Root>,
  "render"
> & {
  className?: string;
};

export function NavbarMenu({
  className,
  children,
  ...props
}: NavbarMenuProps) {
  // In the bar's menu popup the items are sections of their own.
  const placement = useContext(NavbarPlacementContext);
  if (placement === "panel") return <>{children}</>;
  return (
    <BaseNavigationMenu.Root
      {...props}
      render={<div />}
      className={cx("min-w-0", className)}
    >
      <BaseNavigationMenu.List className="flex min-w-0 items-center gap-3">
        {children}
      </BaseNavigationMenu.List>
      <BaseNavigationMenu.Portal>
        <BaseNavigationMenu.Positioner
          sideOffset={8}
          align="start"
          collisionPadding={16}
          className="z-(--ui-z-popover) outline-hidden"
        >
          <BaseNavigationMenu.Popup
            data-ui-popover=""
            data-slot="navbar-menu-popup"
            className={cx(
              popoverPanel,
              popupClasses,
              "w-80 max-w-[calc(100vw-2rem)] p-0",
            )}
          >
            <BaseNavigationMenu.Viewport className="w-full" />
          </BaseNavigationMenu.Popup>
        </BaseNavigationMenu.Positioner>
      </BaseNavigationMenu.Portal>
    </BaseNavigationMenu.Root>
  );
}

type NavbarMenuFooter = {
  href: string;
  label: ReactNode;
  reloadDocument?: boolean;
};

type NavbarMenuItemProps = {
  label: ReactNode;
  // The page the item itself links to. With no href the trigger is a button
  // that only opens the panel.
  href?: string;
  reloadDocument?: boolean;
  current?: boolean;
  // A link below the panel's links, such as "View all templates".
  footer?: NavbarMenuFooter;
  className?: string;
  children?: ReactNode;
};

function MenuChevron() {
  return (
    <BaseNavigationMenu.Icon
      data-slot="navbar-menu-icon"
      className="ms-auto size-4 shrink-0 text-muted-foreground transition-transform duration-(--ui-duration-press) ease-out data-popup-open:rotate-180"
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className="size-4"
      >
        <path
          d="m4 6 4 4 4-4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </BaseNavigationMenu.Icon>
  );
}

export function NavbarMenuItem(props: NavbarMenuItemProps) {
  const placement = useContext(NavbarPlacementContext);
  return placement === "panel" ? (
    <NavbarMenuSection {...props} />
  ) : (
    <NavbarMenuBarItem {...props} />
  );
}

// The disclosure's height animation, as Disclosure's.
const sectionMotion =
  "h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-(--ui-duration-menu) ease-out data-ending-style:h-0 data-starting-style:h-0 data-ending-style:opacity-0 data-starting-style:opacity-0";

function SectionChevron() {
  return (
    <Icon
      name="chevron-down"
      data-slot="navbar-menu-icon"
      className="ms-auto size-4 shrink-0 text-muted-foreground transition-transform duration-(--ui-duration-menu) ease-out group-data-panel-open/nav-item:rotate-180"
    />
  );
}

// A menu item in the bar's menu popup: a section that expands to list its
// links, with their descriptions, and its footer link. Its rows share the
// popup's sliding highlight. It starts open when
// it holds the current page. With an href the label is still a link to the
// item's page, and a chevron button beside it expands the section.
function NavbarMenuSection({
  label,
  href,
  reloadDocument,
  current = false,
  footer,
  className,
  children,
}: NavbarMenuItemProps) {
  const labelId = useId();
  const holdsCurrent =
    current ||
    Children.toArray(children).some(
      (child) =>
        isValidElement<{ current?: boolean }>(child) &&
        child.props.current === true,
    );
  return (
    <Collapsible.Root
      defaultOpen={holdsCurrent}
      data-slot="navbar-menu-section"
      className="flex flex-col"
    >
      {href === undefined ? (
        <Collapsible.Trigger
          render={(triggerProps) => (
            <NavbarButton
              {...triggerProps}
              selected={current}
              className={cx(className, triggerProps.className)}
            >
              <NavbarLabel>{label}</NavbarLabel>
              <SectionChevron />
            </NavbarButton>
          )}
        />
      ) : (
        <div className="flex items-center gap-1">
          <NavbarLink
            href={href}
            reloadDocument={reloadDocument}
            current={current}
            className={cx("flex-1", className)}
          >
            <NavbarLabel id={labelId}>{label}</NavbarLabel>
          </NavbarLink>
          <Collapsible.Trigger
            aria-labelledby={labelId}
            render={(triggerProps) => (
              <NavbarButton {...triggerProps} className={cx("shrink-0", triggerProps.className)}>
                <SectionChevron />
              </NavbarButton>
            )}
          />
        </div>
      )}
      <Collapsible.Panel keepMounted className={sectionMotion}>
        <div className="flex flex-col gap-0.5 ps-4 pt-0.5">
          {children}
          {footer && <SectionFooterLink footer={footer} />}
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

// The link at the end of a section in the menu popup.
function SectionFooterLink({ footer }: { footer: NavbarMenuFooter }) {
  const highlight = useHighlight();
  return (
    <Link
      href={footer.href}
      reloadDocument={footer.reloadDocument}
      data-slot="navbar-menu-footer"
      {...rowHighlightProps(highlight)}
      className={cx(
        "relative isolate flex items-center justify-between gap-2 rounded-item px-3 py-2",
        "text-sm/5 font-medium text-foreground outline-hidden",
        "data-focus:focus-ring",
        !highlight.grouped && "data-hover:bg-foreground/5",
      )}
    >
      <RowHighlight highlight={highlight} />
      <span>{footer.label}</span>
      <Icon
        name="arrow-right"
        className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100"
      />
    </Link>
  );
}

function NavbarMenuBarItem({
  label,
  href,
  reloadDocument,
  current = false,
  footer,
  className,
  children,
}: NavbarMenuItemProps) {
  const value = useId();
  // The panel's links share one hover highlight that slides between them,
  // and fades out on the last one when the pointer leaves, as in the bar.
  const highlight = useHighlightGroup();
  const layout = useId();
  return (
    <BaseNavigationMenu.Item value={value} className="min-w-0">
      <BaseNavigationMenu.Trigger
        nativeButton={href === undefined}
        className="min-w-0"
        render={(triggerProps) => {
          if (href === undefined) {
            return (
              <NavbarButton
                {...triggerProps}
                selected={current}
                className={cx(className, triggerProps.className)}
              >
                <NavbarLabel>{label}</NavbarLabel>
                <MenuChevron />
              </NavbarButton>
            );
          }
          // Base UI marks a non-native trigger as a button. This one is a
          // real link that also opens the panel on hover, so keep the link
          // semantics and its navigation.
          const { role: _role, ...linkProps } = triggerProps as typeof triggerProps & {
            role?: string;
          };
          return (
            <NavbarLink
              {...linkProps}
              href={href}
              reloadDocument={reloadDocument}
              current={current}
              className={cx(className, linkProps.className)}
            >
              <NavbarLabel>{label}</NavbarLabel>
              <MenuChevron />
            </NavbarLink>
          );
        }}
      >
        <NavbarLabel>{label}</NavbarLabel>
        <MenuChevron />
      </BaseNavigationMenu.Trigger>
      <BaseNavigationMenu.Content
        data-slot="navbar-menu-content"
        className="flex w-full flex-col gap-0.5 p-1"
        onPointerLeave={(event) => {
          if (!event.currentTarget.contains(document.activeElement))
            highlight.setActive(null);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node))
            highlight.setActive(null);
        }}
      >
        <HighlightProvider value={highlight}>
          <LayoutGroup id={layout}>
            {children}
            {footer && (
              <>
                <div
                  aria-hidden="true"
                  className="mx-2 my-1 h-px bg-foreground/5 dark:bg-foreground/10"
                />
                <MenuFooterLink footer={footer} />
              </>
            )}
          </LayoutGroup>
        </HighlightProvider>
      </BaseNavigationMenu.Content>
    </BaseNavigationMenu.Item>
  );
}

// The link below a bar menu's panel links, in the panel's highlight group.
function MenuFooterLink({ footer }: { footer: NavbarMenuFooter }) {
  const highlight = useHighlight();
  return (
    <BaseNavigationMenu.Link
      closeOnClick
      render={
        <Link
          href={footer.href}
          reloadDocument={footer.reloadDocument}
          data-slot="navbar-menu-footer"
        />
      }
      {...rowHighlightProps(highlight)}
      className={cx(
        "relative isolate flex items-center justify-between gap-2 rounded-item px-3 py-2",
        "text-sm/5 font-medium text-foreground data-focus:focus-ring",
        !highlight.grouped && "data-hover:bg-foreground/5",
      )}
    >
      <RowHighlight highlight={highlight} />
      <span>{footer.label}</span>
      <svg
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      >
        <path
          d="M3 8h10M9 4l4 4-4 4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </BaseNavigationMenu.Link>
  );
}

type RowHighlightState = ReturnType<typeof useHighlight>;

// A row takes its group's sliding highlight on mouse hover and focus.
function rowHighlightProps(highlight: RowHighlightState) {
  return {
    "data-highlighted": highlight.active ? "" : undefined,
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === "mouse") highlight.activate();
    },
    onFocus: () => highlight.activate(),
  };
}

// The sliding highlight, on the link that has it, or faded out on the last
// link to have it, so the next one slides it over from there.
function RowHighlight({ highlight }: { highlight: RowHighlightState }) {
  if (!highlight.active && !highlight.last) return null;
  return (
    <Highlight className="-z-10 bg-foreground/5" visible={highlight.active} />
  );
}

type NavbarMenuLinkProps = {
  href: string;
  title: ReactNode;
  description?: ReactNode;
  reloadDocument?: boolean;
  current?: boolean;
  className?: string;
};

const menuLinkClasses =
  "relative isolate flex flex-col gap-0.5 rounded-item px-3 py-2 text-start select-none outline-hidden data-focus:focus-ring";

function MenuLinkText({
  title,
  description,
}: Pick<NavbarMenuLinkProps, "title" | "description">) {
  return (
    <>
      <span
        data-slot="navbar-menu-link-title"
        className="text-sm/5 font-medium text-foreground"
      >
        {title}
      </span>
      {description !== undefined && (
        <span
          data-slot="navbar-menu-link-description"
          className="text-sm/5 text-muted-foreground sm:text-xs/5"
        >
          {description}
        </span>
      )}
    </>
  );
}

export function NavbarMenuLink({
  href,
  title,
  description,
  reloadDocument,
  current = false,
  className,
}: NavbarMenuLinkProps) {
  const placement = useContext(NavbarPlacementContext);
  const highlight = useHighlight();
  if (placement === "panel") {
    return (
      <Link
        href={href}
        reloadDocument={reloadDocument}
        aria-current={current ? "page" : undefined}
        data-slot="navbar-menu-link"
        data-current={current ? "" : undefined}
        {...rowHighlightProps(highlight)}
        className={cx(
          menuLinkClasses,
          "data-current:not-data-highlighted:bg-foreground/5",
          !highlight.grouped && "data-hover:bg-foreground/5",
          className,
        )}
      >
        <RowHighlight highlight={highlight} />
        <MenuLinkText title={title} description={description} />
      </Link>
    );
  }
  return (
    <BaseNavigationMenu.Link
      active={current}
      closeOnClick
      render={
        <Link
          href={href}
          reloadDocument={reloadDocument}
          data-slot="navbar-menu-link"
          data-current={current ? "" : undefined}
        />
      }
      {...rowHighlightProps(highlight)}
      // The current link keeps its tint; while the sliding highlight is on
      // it, the highlight is the tint.
      className={cx(
        menuLinkClasses,
        "data-[active]:not-data-highlighted:bg-foreground/5",
        !highlight.grouped && "data-hover:bg-foreground/5",
        className,
      )}
    >
      <RowHighlight highlight={highlight} />
      <MenuLinkText title={title} description={description} />
    </BaseNavigationMenu.Link>
  );
}
