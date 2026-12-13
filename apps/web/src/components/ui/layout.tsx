// Source: ui.harlew.com
// Component: layout
// Version: 0.12.0

import {
  forwardRef,
  type ComponentPropsWithoutRef,
  type ReactElement,
  type Ref,
} from "react";
import { cx } from "@/lib/lewui/cx";
import {
  borderedPaddingClasses,
  borderedPaddingXClasses,
  borderedPaddingYClasses,
  columnClasses,
  directionClasses,
  dividedGapClasses,
  gapClasses,
  paddingClasses,
  paddingXClasses,
  paddingYClasses,
  responsive,
  stackAlignClasses,
  type Responsive,
  type Space,
  type StackAlign,
  type StackDirection,
} from "@/components/ui/lewui/spacing";

export type {
  Breakpoint,
  Responsive,
  Space,
  StackAlign,
  StackDirection,
} from "@/components/ui/lewui/spacing";

// Layout primitives: spacing and arrangement without raw utility classes.
// Every gap and padding takes a step of one scale (none, xs 4px, sm 8px,
// md 16px, lg 24px, xl 32px, 2xl 48px), alone or per breakpoint.

type Tag = keyof HTMLElementTagNameMap;

/**
 * A primitive's own props, then the props of the element `as` renders:
 * `<Stack as="form" noValidate>` takes a form's props and a form's ref.
 */
export type PolymorphicProps<E extends Tag, Own> = Own & {
  as?: E;
  ref?: Ref<HTMLElementTagNameMap[E]>;
} & Omit<ComponentPropsWithoutRef<E>, keyof Own | "as">;

type Polymorphic<Elements extends Tag, Default extends Elements, Own> = {
  <E extends Elements = Default>(
    props: PolymorphicProps<E, Own>,
  ): ReactElement | null;
  displayName?: string;
};

// Inside, every element takes a div's props: the union doesn't narrow.
type InnerProps<Elements extends Tag, Own> = Own & {
  as?: Elements;
} & Omit<ComponentPropsWithoutRef<"div">, keyof Own | "as">;

export type StackElement =
  | "div"
  | "section"
  | "article"
  | "aside"
  | "header"
  | "footer"
  | "nav"
  | "form"
  | "ul"
  | "ol"
  | "li"
  | "fieldset";

type StackOwnProps = {
  /** Space between children; with `divided`, between their contents. */
  gap?: Responsive<Space>;
  /** Cross-axis alignment: children fill the width by default. */
  align?: Responsive<StackAlign>;
  /** A column by default; a row from a breakpoint: { base: "column", sm: "row" }. */
  direction?: Responsive<StackDirection>;
  /** Fill the space left on the parent's main axis (a flex row or column). */
  grow?: boolean;
  /** A hairline between children, with half the gap either side of it. */
  divided?: boolean;
};

export type StackProps<E extends StackElement = "div"> = PolymorphicProps<
  E,
  StackOwnProps
>;

/** Children in a column, evenly spaced. */
export const Stack = forwardRef<HTMLElement, InnerProps<StackElement, StackOwnProps>>(
  function Stack(
    {
      as: Tag = "div",
      gap = "md",
      align = "stretch",
      direction = "column",
      grow = false,
      divided = false,
      className,
      ...props
    },
    ref,
  ) {
    const Element = Tag as "div";
    return (
      <Element
        ref={ref as never}
        data-slot="stack"
        data-divided={divided ? "" : undefined}
        {...props}
        className={cx(
          "flex min-w-0",
          responsive(direction, directionClasses),
          divided
            ? cx("divide-y divide-foreground/5", responsive(gap, dividedGapClasses))
            : responsive(gap, gapClasses),
          responsive(align, stackAlignClasses),
          grow && "flex-1",
          className,
        )}
      />
    );
  },
) as Polymorphic<StackElement, "div", StackOwnProps>;

export type InlineElement = StackElement | "span";

type InlineOwnProps = {
  /** Space between children, both ways when they wrap. */
  gap?: Responsive<Space>;
  /** Cross-axis alignment. */
  align?: "start" | "center" | "end" | "baseline" | "stretch";
  /** Main-axis distribution: `between` pushes the first and last apart. */
  justify?: "start" | "center" | "end" | "between";
  /** Whether children wrap onto new lines when they run out of room. */
  wrap?: boolean;
  /** Fill the space left on the parent's main axis (a flex row or column). */
  grow?: boolean;
};

export type InlineProps<E extends InlineElement = "div"> = PolymorphicProps<
  E,
  InlineOwnProps
>;

const inlineAlign = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  baseline: "items-baseline",
  stretch: "items-stretch",
} as const;

const inlineJustify = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
  between: "justify-between",
} as const;

/** Children in a row: buttons, badges, a label and its value. */
export const Inline = forwardRef<HTMLElement, InnerProps<InlineElement, InlineOwnProps>>(
  function Inline(
    {
      as: Tag = "div",
      gap = "sm",
      align = "center",
      justify = "start",
      wrap = true,
      grow = false,
      className,
      ...props
    },
    ref,
  ) {
    const Element = Tag as "div";
    return (
      <Element
        ref={ref as never}
        data-slot="inline"
        {...props}
        className={cx(
          "flex min-w-0 flex-row",
          wrap ? "flex-wrap" : "flex-nowrap",
          responsive(gap, gapClasses),
          inlineAlign[align],
          inlineJustify[justify],
          grow && "flex-1",
          className,
        )}
      />
    );
  },
) as Polymorphic<InlineElement, "div", InlineOwnProps>;

export type GridColumns = 1 | 2 | 3 | 4 | 5 | 6;
export type GridElement = "div" | "section" | "ul" | "ol" | "form";

type GridOwnProps = {
  /** Equal columns, alone or per breakpoint: { base: 1, sm: 2, lg: 3 }. */
  columns?: Responsive<GridColumns>;
  gap?: Responsive<Space>;
};

export type GridProps<E extends GridElement = "div"> = PolymorphicProps<
  E,
  GridOwnProps
>;

/** Children in equal columns. */
export const Grid = forwardRef<HTMLElement, InnerProps<GridElement, GridOwnProps>>(
  function Grid(
    { as: Tag = "div", columns = 2, gap = "md", className, ...props },
    ref,
  ) {
    const Element = Tag as "div";
    return (
      <Element
        ref={ref as never}
        data-slot="grid"
        {...props}
        className={cx(
          "grid w-full min-w-0",
          responsive(columns, columnClasses),
          responsive(gap, gapClasses),
          className,
        )}
      />
    );
  },
) as Polymorphic<GridElement, "div", GridOwnProps>;

export type ContainerWidth =
  | "xs"
  | "sm"
  | "md"
  | "lg"
  | "xl"
  | "2xl"
  | "3xl"
  | "full";

export type BlockElement =
  | "div"
  | "section"
  | "article"
  | "aside"
  | "header"
  | "footer"
  | "main"
  | "form";

type ContainerOwnProps = {
  /** The widest it gets: xs 20rem, sm 24rem, md 28rem, lg 32rem, xl 36rem, 2xl 42rem, 3xl 48rem. */
  maxWidth?: ContainerWidth;
  /** Centre it in the space it's given. */
  center?: boolean;
};

export type ContainerProps<E extends BlockElement = "div"> = PolymorphicProps<
  E,
  ContainerOwnProps
>;

const containerWidths: Record<ContainerWidth, string> = {
  xs: "max-w-xs",
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
  xl: "max-w-xl",
  "2xl": "max-w-2xl",
  "3xl": "max-w-3xl",
  full: "max-w-none",
};

/** Full width up to a readable maximum. */
export const Container = forwardRef<
  HTMLElement,
  InnerProps<BlockElement, ContainerOwnProps>
>(function Container(
  { as: Tag = "div", maxWidth = "md", center = false, className, ...props },
  ref,
) {
  const Element = Tag as "div";
  return (
    <Element
      ref={ref as never}
      data-slot="container"
      {...props}
      className={cx(
        "w-full min-w-0",
        containerWidths[maxWidth],
        center && "mx-auto",
        className,
      )}
    />
  );
}) as Polymorphic<BlockElement, "div", ContainerOwnProps>;

export type PanelVariant = "filled" | "outline" | "dashed" | "plain";
export type PanelTone = "neutral" | "danger" | "warning" | "success" | "info";

type PanelOwnProps = {
  /** filled and outline match Card; dashed marks an empty or drop area; plain has no surface, only padding. */
  variant?: PanelVariant;
  /** A tinted surface and edge for a zone with a meaning, e.g. a danger zone. */
  tone?: PanelTone;
  padding?: Responsive<Space>;
  /** Left and right padding, in place of `padding` on that axis. */
  paddingX?: Responsive<Space>;
  /** Top and bottom padding, in place of `padding` on that axis. */
  paddingY?: Responsive<Space>;
};

export type PanelProps<E extends BlockElement = "div"> = PolymorphicProps<
  E,
  PanelOwnProps
>;

// Edges are 1px borders rather than rings: the browser snaps a border to
// whole device pixels, so it stays even at a fractional zoom. A filled,
// outline or toned panel's padding is a pixel less to make room for it, so
// its content sits where a plain panel's does.
const panelTones: Record<Exclude<PanelTone, "neutral">, string> = {
  danger:
    "border border-danger-600/20 bg-danger-500/5 shadow-none dark:border-danger-500/25 dark:bg-danger-500/10",
  warning:
    "border border-warning-600/25 bg-warning-500/5 shadow-none dark:border-warning-500/25 dark:bg-warning-500/10",
  success:
    "border border-success-600/20 bg-success-500/5 shadow-none dark:border-success-500/25 dark:bg-success-500/10",
  info: "border border-info-600/20 bg-info-500/5 shadow-none dark:border-info-500/25 dark:bg-info-500/10",
};

const panelVariants: Record<PanelVariant, string> = {
  filled: "border border-border bg-secondary shadow-surface dark:bg-foreground/5 dark:shadow-none",
  outline: "border border-border bg-card shadow-surface dark:shadow-none",
  dashed: "border border-dashed border-foreground/15 dark:border-foreground/20",
  plain: "",
};

/** A padded surface around some content, without Card's header and footer. */
export const Panel = forwardRef<HTMLElement, InnerProps<BlockElement, PanelOwnProps>>(
  function Panel(
    {
      as: Tag = "div",
      variant = "outline",
      tone = "neutral",
      padding = "md",
      paddingX,
      paddingY,
      className,
      ...props
    },
    ref,
  ) {
    const Element = Tag as "div";
    // A dashed panel has always kept its full padding inside its border.
    const bordered =
      tone !== "neutral" || variant === "filled" || variant === "outline";
    return (
      <Element
        ref={ref as never}
        data-slot="panel"
        data-variant={variant}
        data-tone={tone === "neutral" ? undefined : tone}
        {...props}
        className={cx(
          "min-w-0 rounded-container text-card-foreground",
          tone === "neutral" ? panelVariants[variant] : panelTones[tone],
          responsive(padding, bordered ? borderedPaddingClasses : paddingClasses),
          responsive(paddingX, bordered ? borderedPaddingXClasses : paddingXClasses),
          responsive(paddingY, bordered ? borderedPaddingYClasses : paddingYClasses),
          className,
        )}
      />
    );
  },
) as Polymorphic<BlockElement, "div", PanelOwnProps>;
