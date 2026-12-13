// Source: ui.harlew.com
// Component: description-list
// Version: 0.12.0

import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { cx } from "@/lib/lewui/cx";

// What the list is about: one term per fact, with its detail beside it from sm
// up and under it on phones. Terms and details alternate as native dl
// children, so screen readers keep the pairing.
export const DescriptionList = forwardRef<
  HTMLDListElement,
  ComponentPropsWithoutRef<"dl">
>(function DescriptionList({ className, ...props }, ref) {
  return (
    <dl
      ref={ref}
      data-slot="description-list"
      {...props}
      className={cx(
        "grid items-start",
        "sm:grid-cols-[minmax(0,min(50%,20rem))_minmax(0,1fr)]",
        // Phones: the term carries the rule; details sit directly under it.
        "[&>dt]:border-t [&>dt]:border-foreground/5",
        "[&>dt:first-of-type]:border-t-0",
        // sm+: both cells carry the rule, except on the first row.
        "sm:[&>dd]:border-t sm:[&>dd]:border-foreground/5",
        "sm:[&>dt:first-of-type+dd]:border-t-0",
        className,
      )}
    />
  );
});

export const DescriptionTerm = forwardRef<
  HTMLElement,
  ComponentPropsWithoutRef<"dt">
>(function DescriptionTerm({ className, ...props }, ref) {
  return (
    <dt
      ref={ref}
      data-slot="description-term"
      {...props}
      className={cx(
        "min-w-0 pt-3 text-base/6 text-muted-foreground",
        "sm:border-t sm:border-foreground/5 sm:py-3 sm:text-sm/6",
        "sm:first-of-type:border-t-0",
        className,
      )}
    />
  );
});

export const DescriptionDetails = forwardRef<
  HTMLElement,
  ComponentPropsWithoutRef<"dd">
>(function DescriptionDetails({ className, ...props }, ref) {
  return (
    <dd
      ref={ref}
      data-slot="description-details"
      {...props}
      className={cx(
        "min-w-0 pt-1 pb-3 text-base/6 text-foreground",
        "sm:border-t sm:border-foreground/5 sm:py-3 sm:text-sm/6",
        className,
      )}
    />
  );
});
