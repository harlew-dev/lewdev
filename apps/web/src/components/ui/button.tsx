// Source: ui.harlew.com
// Component: button
// Version: 0.12.0

import {
  forwardRef,
  useId,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type ReactNode,
  type Ref,
} from "react";
import { Button as BaseButton } from "@base-ui/react/button";
import { cx } from "@/lib/lewui/cx";
import { HitArea } from "@/components/ui/lewui/hit-area";
import { useInteractive } from "@/lib/lewui/interactive";
import { Link } from "@/components/ui/link";
import { Tooltip } from "@/components/ui/tooltip";
import { Spinner } from "@/components/ui/spinner";

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "danger"
  | "warning"
  | "glass";

// The box: 44px/16px on phones, 36px/14px from sm. The paddings include the
// 1px border every variant draws (transparent where a variant has none), so
// a solid and a ghost button are the same size.
const buttonClasses = [
  "group relative inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap",
  "h-11 rounded-control border px-control-3.5 text-base/6 font-semibold sm:h-9 sm:px-control-3 sm:text-sm/6",
  "cursor-default select-none",
  "transition-[background-color,border-color,color,box-shadow,scale] duration-(--ui-duration-press) ease-out",
  "motion-safe:not-data-disabled:data-active:scale-(--ui-press-scale)",
  "focus-visible:focus-ring",
  "data-disabled:opacity-50 data-disabled:shadow-none data-disabled:after:hidden",
  // The hover/press tint is a layer under the label so the fill and its edge
  // stay one paint, and forced-colours mode can drop it. A trigger keeps it
  // while its menu or popover is open (data-popup-open).
  "before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] before:opacity-0 before:transition-opacity before:duration-(--ui-duration-press) before:ease-out",
  "data-hover:before:opacity-100 data-popup-open:before:opacity-100 data-active:before:opacity-100",
].join(" ");

const variantClasses: Record<ButtonVariant, string> = {
  primary: [
    "border-primary-border bg-primary text-primary-foreground shadow-control",
    "dark:bg-primary dark:shadow-none",
    "before:bg-primary-foreground/10 dark:before:bg-primary-foreground/5",
    // Keep the rounded highlight inside the border. A negative offset can
    // snap differently from the border at fractional zoom and dim the edge.
    "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_1px_0_color-mix(in_oklab,var(--primary-foreground)_15%,transparent)]",
  ].join(" "),
  secondary: [
    "border-border bg-secondary text-secondary-foreground shadow-surface",
    "dark:shadow-none",
    "before:bg-foreground/5 dark:before:bg-foreground/10",
  ].join(" "),
  outline: [
    "border-foreground/10 bg-transparent text-foreground",
    "dark:border-foreground/15",
    "before:bg-foreground/2.5 dark:before:bg-foreground/5",
  ].join(" "),
  ghost: [
    "border-transparent bg-transparent text-foreground",
    "before:bg-foreground/5 dark:before:bg-foreground/10",
  ].join(" "),
  danger: [
    "border-danger-700/90 bg-danger-600 text-destructive-foreground shadow-control",
    "dark:shadow-none",
    "before:bg-destructive-foreground/10",
    "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_1px_0_color-mix(in_oklab,var(--destructive-foreground)_15%,transparent)]",
  ].join(" "),
  // A caution, such as a count of warnings: the warning fill with its own
  // dark ink, which reads on yellow in both themes.
  warning: [
    "border-warning-600/80 bg-warning text-warning-foreground shadow-control",
    "dark:border-warning-400/60 dark:shadow-none",
    "before:bg-warning-foreground/10",
    "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_1px_0_color-mix(in_oklab,white_25%,transparent)]",
  ].join(" "),
  // The translucent menus' glass, for a button floating over content. It
  // takes the popover's ink too, so an inverted menu theme stays legible.
  glass: [
    "border-popover-foreground/10 bg-popover text-popover-foreground shadow-control",
    "backdrop-blur-(--ui-popover-blur) backdrop-saturate-180",
    "before:bg-popover-foreground/5 dark:before:bg-popover-foreground/10",
  ].join(" "),
};

const iconClasses: Record<ButtonVariant, string> = {
  primary:
    "*:data-[slot=icon]:text-primary-icon group-data-hover:*:data-[slot=icon]:text-primary-icon-active group-data-popup-open:*:data-[slot=icon]:text-primary-icon-active group-data-active:*:data-[slot=icon]:text-primary-icon-active",
  danger:
    "*:data-[slot=icon]:text-danger-300 group-data-hover:*:data-[slot=icon]:text-danger-200 group-data-popup-open:*:data-[slot=icon]:text-danger-200 group-data-active:*:data-[slot=icon]:text-danger-200",
  warning:
    "*:data-[slot=icon]:text-warning-foreground/70 group-data-hover:*:data-[slot=icon]:text-warning-foreground group-data-popup-open:*:data-[slot=icon]:text-warning-foreground group-data-active:*:data-[slot=icon]:text-warning-foreground",
  secondary: outlineIcons(),
  outline: outlineIcons(),
  ghost: outlineIcons(),
  glass:
    "*:data-[slot=icon]:text-popover-foreground/60 group-data-hover:*:data-[slot=icon]:text-popover-foreground/85 group-data-popup-open:*:data-[slot=icon]:text-popover-foreground/85 group-data-active:*:data-[slot=icon]:text-popover-foreground/85",
};

function outlineIcons() {
  return [
    "*:data-[slot=icon]:text-shade-500",
    "group-data-hover:*:data-[slot=icon]:text-shade-700 group-data-popup-open:*:data-[slot=icon]:text-shade-700 group-data-active:*:data-[slot=icon]:text-shade-700",
    "dark:group-data-hover:*:data-[slot=icon]:text-shade-400 dark:group-data-popup-open:*:data-[slot=icon]:text-shade-400 dark:group-data-active:*:data-[slot=icon]:text-shade-400",
  ].join(" ");
}

const contentClasses = [
  "relative inline-flex items-center justify-center gap-2",
  "*:data-[slot=icon]:size-5 *:data-[slot=icon]:shrink-0 *:data-[slot=icon]:-mx-0.5",
  "sm:*:data-[slot=icon]:size-4",
  "forced-colors:*:data-[slot=icon]:text-[ButtonText]",
].join(" ");

const spinnerClasses: Record<ButtonVariant, string> = {
  primary: "text-primary-foreground",
  danger: "text-destructive-foreground",
  warning: "text-warning-foreground",
  secondary: "text-muted-foreground",
  outline: "text-muted-foreground",
  ghost: "text-muted-foreground",
  glass: "text-popover-foreground/70",
};

type CommonProps = {
  variant?: ButtonVariant;
  // The button form only: a link always navigates.
  loading?: boolean;
  // What is happening while `loading`, such as "Saving…": shown beside the
  // spinner and announced, so the reader keeps the context.
  loadingLabel?: string;
  // Why a disabled button can't be used: a tooltip and its description.
  disabledReason?: string;
  // The full width of its container; in a row, the space the other items
  // leave.
  fullWidth?: boolean;
  className?: string;
  children?: ReactNode;
};

type ButtonAsButton = CommonProps &
  Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    "className" | "children" | "color"
  > & { href?: undefined; reloadDocument?: never };

type ButtonAsLink = CommonProps &
  Omit<
    AnchorHTMLAttributes<HTMLAnchorElement>,
    "className" | "children" | "href"
  > & { href: string; reloadDocument?: boolean };

export type ButtonProps = ButtonAsButton | ButtonAsLink;

export const Button = forwardRef<HTMLElement, ButtonProps>(function Button(
  props,
  ref,
) {
  const {
    variant = "primary",
    loading = false,
    loadingLabel,
    disabledReason,
    fullWidth = false,
    className,
    children,
    ...rest
  } = props;
  // w-full fills a column; shrink lets it give way to its neighbours in a row.
  const width = fullWidth && "w-full shrink";
  const reasonId = useId();
  const isLink = "href" in props && props.href !== undefined;
  const disabled = !isLink && (props as ButtonAsButton).disabled === true;
  const explained = Boolean(disabledReason) && disabled && !loading;
  const hasWrapper = disabledReason !== undefined;
  const interactive = useInteractive<HTMLElement>(
    rest as Parameters<typeof useInteractive<HTMLElement>>[0],
  );
  const describedBy = explained
    ? [rest["aria-describedby"], reasonId].filter(Boolean).join(" ")
    : rest["aria-describedby"];
  // With a wrapper, className is placement for the wrapper; the button fills
  // it so toggling disabled never changes the outer box.
  const classes = cx(
    buttonClasses,
    variantClasses[variant],
    hasWrapper && "w-full",
    !hasWrapper && width,
    explained && "pointer-events-none",
    !hasWrapper && className,
  );
  // With a loading label, the label and the loading line share one grid
  // cell, so the button is as wide as the longer and never jumps. The label
  // only fades, so it stays the button's name; the live region beside the
  // button says the loading line once instead.
  const labelled = Boolean(loadingLabel) && !isLink;
  const content = labelled ? (
    <span data-slot="button-labels" className="inline-grid">
      <span
        data-slot="button-content"
        className={cx(
          contentClasses,
          iconClasses[variant],
          "col-start-1 row-start-1",
          loading && "opacity-0",
        )}
      >
        {children}
      </span>
      <span
        aria-hidden="true"
        data-slot="button-loading"
        className={cx(contentClasses, "col-start-1 row-start-1", !loading && "invisible")}
      >
        <span data-slot="button-spinner" className={cx("flex", spinnerClasses[variant])}>
          <Spinner size={16} />
        </span>
        {loadingLabel}
      </span>
    </span>
  ) : (
    <>
      <span
        data-slot="button-content"
        className={cx(
          contentClasses,
          iconClasses[variant],
          loading && "opacity-0",
        )}
      >
        {children}
      </span>
      {loading && (
        <span
          data-slot="button-spinner"
          className={cx(
            "pointer-events-none absolute inset-0 flex items-center justify-center",
            spinnerClasses[variant],
          )}
        >
          <Spinner size={16} />
        </span>
      )}
    </>
  );

  if (isLink) {
    return (
      <Link
        {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)}
        ref={ref as Ref<HTMLAnchorElement>}
        href={props.href}
        reloadDocument={props.reloadDocument}
        data-slot="button"
        className={cx(buttonClasses, variantClasses[variant], width, className)}
      >
        <HitArea>{content}</HitArea>
      </Link>
    );
  }

  const button = (
    <BaseButton
      {...(rest as ButtonHTMLAttributes<HTMLButtonElement>)}
      ref={ref}
      type={(rest as ButtonHTMLAttributes<HTMLButtonElement>).type ?? "button"}
      disabled={loading || disabled}
      focusableWhenDisabled={explained}
      aria-busy={loading ? "true" : undefined}
      aria-describedby={describedBy}
      data-slot="button"
      data-loading={loading ? "" : undefined}
      {...interactive}
      className={classes}
    >
      <HitArea>{content}</HitArea>
    </BaseButton>
  );

  // Mounted before loading starts, so the loading label is announced.
  const status = labelled && (
    <span role="status" data-slot="button-status" className="sr-only">
      {loading ? loadingLabel : ""}
    </span>
  );

  if (!hasWrapper) {
    if (!status) return button;
    return (
      <>
        {button}
        {status}
      </>
    );
  }

  return (
    <Tooltip content={disabledReason} disabled={!explained}>
      <span data-slot="button-wrapper" className={cx("inline-flex", width, className)}>
        {button}
        <span id={reasonId} hidden>
          {disabledReason}
        </span>
        {status}
      </span>
    </Tooltip>
  );
});
