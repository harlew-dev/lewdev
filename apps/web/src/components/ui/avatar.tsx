// Source: ui.harlew.com
// Component: avatar
// Version: 0.12.0

import {
  forwardRef,
  useEffect,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import { cx } from "@/lib/lewui/cx";

export type AvatarShape = "square" | "circle";
export type AvatarVariant = "solid" | "soft" | "none";

const sizeClasses = {
  24: "size-6",
  32: "size-8",
  40: "size-10",
  56: "size-14",
} as const;

export type AvatarSize = keyof typeof sizeClasses;

export type AvatarProps = Omit<ComponentPropsWithoutRef<"span">, "children"> & {
  src?: string | null;
  initials?: string;
  alt?: string;
  shape?: AvatarShape;
  variant?: AvatarVariant;
  size?: AvatarSize;
};

// A square avatar's radius is 20% of its size, so it stays proportional at
// any size rather than picking one radius for every caller's size class, and
// 0 in a square theme (zero control radius).
const squareShape = "rounded-[min(var(--ui-radius-control)*999,20%)]";

const variantClasses: Record<AvatarVariant, string> = {
  solid:
    "bg-shade-900 text-[oklch(1_0_0)] dark:bg-[oklch(1_0_0)] dark:text-shade-950",
  soft: "bg-shade-100 text-shade-600 dark:bg-shade-800 dark:text-shade-300",
  none: "",
};

const avatarClasses =
  "relative inline-grid shrink-0 align-middle overflow-hidden";

// The 1px inside edge is deliberately neutral black/white, so a photo's own
// colours never fringe against it. It is its own layer after the image, which
// would otherwise paint over an inset ring on the avatar. A border rather
// than a ring, so the edge stays even at a fractional zoom.
const edgeClasses =
  "pointer-events-none absolute inset-0 border border-[oklch(0_0_0/0.1)] dark:border-[oklch(1_0_0/0.1)]";

export const Avatar = forwardRef<HTMLSpanElement, AvatarProps>(function Avatar(
  {
    src = null,
    initials,
    alt = "",
    shape = "square",
    variant = "solid",
    size = 40,
    className,
    ...props
  },
  ref,
) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <span
      ref={ref}
      data-slot="avatar"
      {...props}
      className={cx(
        avatarClasses,
        sizeClasses[size],
        shape === "circle" ? "rounded-full" : squareShape,
        variantClasses[variant],
        className,
      )}
    >
      <svg
        data-slot="avatar-initials"
        viewBox="0 0 100 100"
        aria-hidden={alt ? undefined : true}
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        className="col-start-1 row-start-1 size-full uppercase select-none"
      >
        <text
          x="50"
          y="50"
          textAnchor="middle"
          dominantBaseline="central"
          // Two wide letters (MW) need room inside a circle.
          fontSize={initials && initials.length > 1 ? "42" : "48"}
          fontWeight="500"
          fill="currentColor"
        >
          {initials}
        </text>
      </svg>
      {src && !failed && (
        <img
          src={src}
          alt={alt}
          data-slot="avatar-image"
          onError={() => setFailed(true)}
          className="col-start-1 row-start-1 size-full object-cover"
        />
      )}
      <span
        aria-hidden="true"
        data-slot="avatar-edge"
        className={cx(
          edgeClasses,
          shape === "circle" ? "rounded-full" : squareShape,
        )}
      />
    </span>
  );
});
