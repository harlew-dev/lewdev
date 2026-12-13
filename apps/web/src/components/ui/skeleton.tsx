// Source: ui.harlew.com
// Component: skeleton
// Version: 0.12.0

import type { ComponentPropsWithoutRef } from "react";
import { cx } from "@/lib/lewui/cx";

// A linear shimmer reads as "loading" without the opacity pulse, which is
// movement and stops under reduced motion.
const shimmerClasses =
  "animate-shimmer bg-linear-to-r from-foreground/5 via-foreground/10 to-foreground/5 bg-[length:200%_100%]";

export type SkeletonProps = ComponentPropsWithoutRef<"div">;

// One placeholder block. Set its width and height with className.
export function Skeleton({ className, ...props }: SkeletonProps) {
  return (
    <div
      {...props}
      aria-hidden="true"
      data-slot="skeleton"
      className={cx(shimmerClasses, "rounded", className)}
    />
  );
}

export function SkeletonText({
  lines = 3,
  label,
  className,
}: {
  // How many lines to draw; the last is shorter.
  lines?: number;
  // What is loading, announced politely when given.
  label?: string;
  className?: string;
}) {
  return (
    <div data-slot="skeleton-text" className={cx("grid gap-2", className)}>
      {label && (
        <span role="status" className="sr-only">
          {label}
        </span>
      )}
      {Array.from({ length: Math.max(0, lines) }, (_, line) => (
        <Skeleton
          key={line}
          className={cx("h-4 w-full", line === lines - 1 && "w-3/5")}
        />
      ))}
    </div>
  );
}
