// Source: ui.harlew.com
// Component: divider
// Version: 0.12.0

import type { ComponentPropsWithoutRef } from "react";
import { cx } from "@/lib/lewui/cx";

export type DividerVariant = "default" | "soft";

export type DividerProps = Omit<
  ComponentPropsWithoutRef<"hr">,
  "color"
> & {
  variant?: DividerVariant;
};

// A rule between sections. It sets no margins: the caller places it, usually
// with `my-10` between settings sections.
const variantClasses: Record<DividerVariant, string> = {
  default: "[border-block-start:1px_solid_var(--border)]",
  soft: "[border-block-start:1px_solid_color-mix(in_oklab,var(--foreground)_5%,transparent)]",
};

export function Divider({
  variant = "default",
  className,
  ...props
}: DividerProps) {
  return (
    <hr
      data-slot="divider"
      role="presentation"
      {...props}
      className={cx("w-full", variantClasses[variant], className)}
    />
  );
}
