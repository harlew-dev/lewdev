// Source: ui.harlew.com
// Component: heading
// Version: 0.12.0

import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { cx } from "@/lib/lewui/cx";

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;
export type HeadingSize = "xs" | "sm" | "base" | "lg" | "xl" | "2xl";
export type SubheadingSize = "sm" | "base" | "lg";
export type DisplaySize = "md" | "lg" | "xl";

const tags = {
  1: "h1",
  2: "h2",
  3: "h3",
  4: "h4",
  5: "h5",
  6: "h6",
} as const;

// Sizes come from the theme's type scale (--ui-text-*). Text is a step larger
// below `sm`, where it's read at arm's length on a phone; Display grows the
// other way, from a phone up to a hero.
const sharedClasses =
  "font-heading font-(--ui-heading-weight) text-foreground text-balance";

// The theme's tight tracking suits large headings only: at 14-16px a serif's
// narrow word space all but closes up, so small sizes keep normal tracking.
const tight = "tracking-(--ui-heading-tracking)";

const headingSizes: Record<HeadingSize, string> = {
  xs: "text-(length:--ui-text-base)/7 sm:text-(length:--ui-text-sm)/6",
  sm: "text-(length:--ui-text-lg)/7 sm:text-(length:--ui-text-base)/7",
  base: "text-(length:--ui-text-xl)/7 sm:text-(length:--ui-text-lg)/7",
  lg: cx(tight, "text-(length:--ui-text-2xl)/8 sm:text-(length:--ui-text-xl)/8"),
  xl: cx(tight, "text-(length:--ui-text-3xl)/9 sm:text-(length:--ui-text-2xl)/8"),
  "2xl": cx(
    tight,
    "text-(length:--ui-text-4xl)/10 sm:text-(length:--ui-text-3xl)/9",
  ),
};

const subheadingSizes: Record<SubheadingSize, string> = {
  sm: "text-(length:--ui-text-sm)/6 sm:text-(length:--ui-text-xs)/5",
  base: "text-(length:--ui-text-base)/7 sm:text-(length:--ui-text-sm)/6",
  lg: "text-(length:--ui-text-lg)/7 sm:text-(length:--ui-text-base)/7",
};

const displaySizes: Record<DisplaySize, string> = {
  md: "text-(length:--ui-text-3xl)/[1.1] sm:text-(length:--ui-text-4xl)/[1.1]",
  lg: "text-(length:--ui-text-4xl)/[1.1] sm:text-(length:--ui-text-5xl)/[1.1]",
  xl: "text-(length:--ui-text-5xl)/[1.1] sm:text-(length:--ui-text-6xl)/[1.1]",
};

export type HeadingProps = ComponentPropsWithoutRef<"h1"> & {
  /** The element, h1 to h6: the document outline, not the size. */
  level?: HeadingLevel;
  /** The look. Defaults to `lg` at every level. */
  size?: HeadingSize;
};

export const Heading = forwardRef<HTMLHeadingElement, HeadingProps>(
  function Heading({ level = 1, size = "lg", className, ...props }, ref) {
    const Tag = tags[level];
    return (
      <Tag
        ref={ref}
        data-slot="heading"
        {...props}
        className={cx(sharedClasses, headingSizes[size], className)}
      />
    );
  },
);

export type SubheadingProps = ComponentPropsWithoutRef<"h2"> & {
  level?: HeadingLevel;
  size?: SubheadingSize;
};

export const Subheading = forwardRef<HTMLHeadingElement, SubheadingProps>(
  function Subheading({ level = 2, size = "base", className, ...props }, ref) {
    const Tag = tags[level];
    return (
      <Tag
        ref={ref}
        data-slot="subheading"
        {...props}
        className={cx(sharedClasses, subheadingSizes[size], className)}
      />
    );
  },
);

export type DisplayProps = ComponentPropsWithoutRef<"h1"> & {
  level?: HeadingLevel;
  size?: DisplaySize;
};

/** A hero or marketing headline, larger than any Heading. */
export const Display = forwardRef<HTMLHeadingElement, DisplayProps>(
  function Display({ level = 1, size = "md", className, ...props }, ref) {
    const Tag = tags[level];
    return (
      <Tag
        ref={ref}
        data-slot="display"
        {...props}
        className={cx(sharedClasses, tight, displaySizes[size], className)}
      />
    );
  },
);

/** A short label above a heading: the section, category or step. */
export const Eyebrow = forwardRef<
  HTMLParagraphElement,
  ComponentPropsWithoutRef<"p">
>(function Eyebrow({ className, ...props }, ref) {
  return (
    <p
      ref={ref}
      data-slot="eyebrow"
      {...props}
      className={cx(
        "text-(length:--ui-text-sm)/6 font-medium text-primary-content",
        className,
      )}
    />
  );
});

/** The introduction under a page or section title, larger than body text. */
export const Lead = forwardRef<
  HTMLParagraphElement,
  ComponentPropsWithoutRef<"p">
>(function Lead({ className, ...props }, ref) {
  return (
    <p
      ref={ref}
      data-slot="lead"
      {...props}
      className={cx(
        "text-(length:--ui-text-xl)/8 text-muted-foreground sm:text-(length:--ui-text-lg)/7",
        className,
      )}
    />
  );
});

export const HeadingGroup = forwardRef<
  HTMLElement,
  ComponentPropsWithoutRef<"hgroup">
>(function HeadingGroup({ className, ...props }, ref) {
  return (
    <hgroup
      ref={ref}
      data-slot="heading-group"
      {...props}
      className={cx("flex flex-col gap-2", className)}
    />
  );
});
