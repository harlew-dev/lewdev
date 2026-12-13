// Source: ui.harlew.com
// Component: text
// Version: 0.12.0

import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { cx } from "@/lib/lewui/cx";
import { Clickable } from "@/components/ui/clickable";
import { Link, type LinkProps } from "@/components/ui/link";
import {
  textAligns,
  textSizes,
  textTones,
  type TextAlign,
  type TextSize,
  type TextTone,
  type TextWeight,
} from "@/components/ui/lewui/text-styles";

export type { TextAlign, TextSize, TextTone, TextWeight };

export type TextProps = ComponentPropsWithoutRef<"p"> & {
  /** The element: a paragraph, or `span`/`div` inline or in a cell. */
  as?: "p" | "span" | "div";
  size?: TextSize;
  tone?: TextTone;
  /** With no weight, the text keeps its regular weight and gets no class. */
  weight?: TextWeight;
  /** One line, cut off with an ellipsis. */
  truncate?: boolean;
  /** Equal-width digits, so numbers line up in a column or as they change. */
  tabular?: boolean;
  /** The theme's monospace font: codes, tokens, keys, log lines. */
  mono?: boolean;
  /** Horizontal alignment; `start` and `end` follow the writing direction. */
  align?: TextAlign;
};

const textWeights: Record<TextWeight, string> = {
  regular: "font-normal",
  medium: "font-medium",
  semibold: "font-semibold",
};

export const Text = forwardRef<HTMLElement, TextProps>(
  function Text(
    {
      as: Tag = "p",
      size = "base",
      tone = "muted",
      weight,
      truncate,
      tabular,
      mono,
      align,
      className,
      ...props
    },
    ref,
  ) {
    return (
      <Tag
        // The union of element refs doesn't narrow; each is an HTMLElement.
        ref={ref as never}
        data-slot="text"
        {...props}
        className={cx(
          textSizes[size],
          textTones[tone],
          weight && textWeights[weight],
          truncate && "truncate",
          tabular && "tabular-nums",
          mono && "font-mono",
          align && textAligns[align],
          className,
        )}
      />
    );
  },
);

export type CaptionProps = ComponentPropsWithoutRef<"p"> & {
  /** A paragraph, a figure's `figcaption` or a table's `caption`. */
  as?: "p" | "figcaption" | "caption";
  /** Horizontal alignment; `start` and `end` follow the writing direction. */
  align?: TextAlign;
};

/** Small print: a figure or table caption, a footnote, a legal line. */
export const Caption = forwardRef<HTMLElement, CaptionProps>(function Caption(
  { as: Tag = "p", align, className, ...props },
  ref,
) {
  return (
    <Tag
      // The union of element refs doesn't narrow; each is an HTMLElement.
      ref={ref as never}
      data-slot="caption"
      {...props}
      className={cx(
        "text-(length:--ui-text-sm)/5 text-muted-foreground sm:text-(length:--ui-text-xs)/5",
        Tag === "caption" && "caption-bottom text-start",
        align && textAligns[align],
        className,
      )}
    />
  );
});

export type NumeralSize = "sm" | "md" | "lg";

export type NumeralProps = ComponentPropsWithoutRef<"div"> & {
  /** A block by default; `span` inside a row of text, `p` on its own. */
  as?: "div" | "span" | "p";
  /** sm is a figure in a list of label/value rows; md a stat's value; lg a headline number. */
  size?: NumeralSize;
};

// md and lg are the heading face (a stat reads as a headline), a step
// larger below `sm` like Heading; sm stays in the body face, medium weight.
const numeralSizes: Record<NumeralSize, string> = {
  sm: "text-(length:--ui-text-2xl)/8 font-medium sm:text-(length:--ui-text-xl)/7",
  md: "font-heading font-(--ui-heading-weight) tracking-(--ui-heading-tracking) text-(length:--ui-text-3xl)/8 sm:text-(length:--ui-text-2xl)/8",
  lg: "font-heading font-(--ui-heading-weight) tracking-(--ui-heading-tracking) text-(length:--ui-text-4xl)/10 sm:text-(length:--ui-text-3xl)/9",
};

/** A number shown large: a stat's value, a total, a count. Not a heading. */
export const Numeral = forwardRef<HTMLElement, NumeralProps>(function Numeral(
  { as: Tag = "div", size = "md", className, ...props },
  ref,
) {
  return (
    <Tag
      // The union of element refs doesn't narrow; each is an HTMLElement.
      ref={ref as never}
      data-slot="numeral"
      {...props}
      className={cx(
        "text-foreground tabular-nums",
        numeralSizes[size],
        className,
      )}
    />
  );
});

/** A keyboard key. Put one Kbd per key for a combination: ⌘ K. */
export const Kbd = forwardRef<HTMLElement, ComponentPropsWithoutRef<"kbd">>(
  function Kbd({ className, ...props }, ref) {
    return (
      <kbd
        ref={ref}
        data-slot="kbd"
        {...props}
        className={cx(
          "inline-flex h-5 min-w-5 items-center justify-center px-1 align-middle",
          "rounded-[calc(var(--ui-radius-selector)-1px)] border border-foreground/10 bg-foreground/2.5",
          "font-sans text-(length:--ui-text-xs) font-medium text-muted-foreground",
          "dark:border-foreground/20 dark:bg-foreground/5",
          className,
        )}
      />
    );
  },
);

const linkClasses = [
  "text-foreground underline decoration-foreground/50 underline-offset-2",
  "transition-[text-decoration-color] duration-(--ui-duration-press) ease-out",
  // A HoverCard's trigger keeps it while the card is open.
  "data-hover:decoration-foreground data-popup-open:decoration-foreground",
].join(" ");

export const TextLink = forwardRef<HTMLAnchorElement, LinkProps>(
  function TextLink({ className, ...props }, ref) {
    return (
      <Link
        ref={ref}
        data-slot="text-link"
        {...props}
        className={cx(linkClasses, className)}
      />
    );
  },
);

export const TextButton = forwardRef<
  HTMLElement,
  ComponentPropsWithoutRef<"button">
>(function TextButton({ className, ...props }, ref) {
  return (
    <Clickable
      ref={ref}
      data-slot="text-button"
      {...props}
      className={cx(
        linkClasses,
        "focus-visible:focus-ring",
        className,
      )}
    />
  );
});

export const Strong = forwardRef<
  HTMLElement,
  ComponentPropsWithoutRef<"strong">
>(function Strong({ className, ...props }, ref) {
  return (
    <strong
      ref={ref}
      data-slot="strong"
      {...props}
      className={cx("font-medium text-foreground", className)}
    />
  );
});

export const Code = forwardRef<HTMLElement, ComponentPropsWithoutRef<"code">>(
  function Code({ className, ...props }, ref) {
    return (
      <code
        ref={ref}
        data-slot="code"
        {...props}
        className={cx(
          "rounded-[calc(var(--ui-radius-selector)-1px)] border border-foreground/10 bg-foreground/2.5 px-0.5 font-medium text-foreground",
          "text-sm sm:text-caption",
          "dark:border-foreground/20 dark:bg-foreground/5",
          className,
        )}
      />
    );
  },
);
