// Source: ui.harlew.com
// Component: spacing
// Version: 0.12.0

// The spacing scale the layout primitives share, and the responsive-value
// helper. Class names are written out in full so Tailwind finds them.

export type Space = "none" | "xs" | "sm" | "md" | "lg" | "xl" | "2xl";
export type Breakpoint = "base" | "sm" | "md" | "lg";
/** One value, or one per breakpoint: { base: "sm", md: "lg" }. */
export type Responsive<T> = T | Partial<Record<Breakpoint, T>>;

const breakpoints: readonly Breakpoint[] = ["base", "sm", "md", "lg"];

export const gapClasses: Record<Breakpoint, Record<Space, string>> = {
  base: { "none": "gap-0", "xs": "gap-1", "sm": "gap-2", "md": "gap-4", "lg": "gap-6", "xl": "gap-8", "2xl": "gap-12" },
  sm: { "none": "sm:gap-0", "xs": "sm:gap-1", "sm": "sm:gap-2", "md": "sm:gap-4", "lg": "sm:gap-6", "xl": "sm:gap-8", "2xl": "sm:gap-12" },
  md: { "none": "md:gap-0", "xs": "md:gap-1", "sm": "md:gap-2", "md": "md:gap-4", "lg": "md:gap-6", "xl": "md:gap-8", "2xl": "md:gap-12" },
  lg: { "none": "lg:gap-0", "xs": "lg:gap-1", "sm": "lg:gap-2", "md": "lg:gap-4", "lg": "lg:gap-6", "xl": "lg:gap-8", "2xl": "lg:gap-12" },
};

export const paddingClasses: Record<Breakpoint, Record<Space, string>> = {
  base: { "none": "p-0", "xs": "p-1", "sm": "p-2", "md": "p-4", "lg": "p-6", "xl": "p-8", "2xl": "p-12" },
  sm: { "none": "sm:p-0", "xs": "sm:p-1", "sm": "sm:p-2", "md": "sm:p-4", "lg": "sm:p-6", "xl": "sm:p-8", "2xl": "sm:p-12" },
  md: { "none": "md:p-0", "xs": "md:p-1", "sm": "md:p-2", "md": "md:p-4", "lg": "md:p-6", "xl": "md:p-8", "2xl": "md:p-12" },
  lg: { "none": "lg:p-0", "xs": "lg:p-1", "sm": "lg:p-2", "md": "lg:p-4", "lg": "lg:p-6", "xl": "lg:p-8", "2xl": "lg:p-12" },
};

// Panel's per-axis padding: px/py come after p-* so the axis value wins.
export const paddingXClasses: Record<Breakpoint, Record<Space, string>> = {
  base: { "none": "px-0", "xs": "px-1", "sm": "px-2", "md": "px-4", "lg": "px-6", "xl": "px-8", "2xl": "px-12" },
  sm: { "none": "sm:px-0", "xs": "sm:px-1", "sm": "sm:px-2", "md": "sm:px-4", "lg": "sm:px-6", "xl": "sm:px-8", "2xl": "sm:px-12" },
  md: { "none": "md:px-0", "xs": "md:px-1", "sm": "md:px-2", "md": "md:px-4", "lg": "md:px-6", "xl": "md:px-8", "2xl": "md:px-12" },
  lg: { "none": "lg:px-0", "xs": "lg:px-1", "sm": "lg:px-2", "md": "lg:px-4", "lg": "lg:px-6", "xl": "lg:px-8", "2xl": "lg:px-12" },
};

export const paddingYClasses: Record<Breakpoint, Record<Space, string>> = {
  base: { "none": "py-0", "xs": "py-1", "sm": "py-2", "md": "py-4", "lg": "py-6", "xl": "py-8", "2xl": "py-12" },
  sm: { "none": "sm:py-0", "xs": "sm:py-1", "sm": "sm:py-2", "md": "sm:py-4", "lg": "sm:py-6", "xl": "sm:py-8", "2xl": "sm:py-12" },
  md: { "none": "md:py-0", "xs": "md:py-1", "sm": "md:py-2", "md": "md:py-4", "lg": "md:py-6", "xl": "md:py-8", "2xl": "md:py-12" },
  lg: { "none": "lg:py-0", "xs": "lg:py-1", "sm": "lg:py-2", "md": "lg:py-4", "lg": "lg:py-6", "xl": "lg:py-8", "2xl": "lg:py-12" },
};

// The same padding inside a 1px border: each step a pixel less, so the
// content sits as far from the outer edge as it would without one.
export const borderedPaddingClasses: Record<Breakpoint, Record<Space, string>> = {
  base: { "none": "p-0", "xs": "p-0.75", "sm": "p-1.75", "md": "p-3.75", "lg": "p-5.75", "xl": "p-7.75", "2xl": "p-11.75" },
  sm: { "none": "sm:p-0", "xs": "sm:p-0.75", "sm": "sm:p-1.75", "md": "sm:p-3.75", "lg": "sm:p-5.75", "xl": "sm:p-7.75", "2xl": "sm:p-11.75" },
  md: { "none": "md:p-0", "xs": "md:p-0.75", "sm": "md:p-1.75", "md": "md:p-3.75", "lg": "md:p-5.75", "xl": "md:p-7.75", "2xl": "md:p-11.75" },
  lg: { "none": "lg:p-0", "xs": "lg:p-0.75", "sm": "lg:p-1.75", "md": "lg:p-3.75", "lg": "lg:p-5.75", "xl": "lg:p-7.75", "2xl": "lg:p-11.75" },
};

export const borderedPaddingXClasses: Record<Breakpoint, Record<Space, string>> = {
  base: { "none": "px-0", "xs": "px-0.75", "sm": "px-1.75", "md": "px-3.75", "lg": "px-5.75", "xl": "px-7.75", "2xl": "px-11.75" },
  sm: { "none": "sm:px-0", "xs": "sm:px-0.75", "sm": "sm:px-1.75", "md": "sm:px-3.75", "lg": "sm:px-5.75", "xl": "sm:px-7.75", "2xl": "sm:px-11.75" },
  md: { "none": "md:px-0", "xs": "md:px-0.75", "sm": "md:px-1.75", "md": "md:px-3.75", "lg": "md:px-5.75", "xl": "md:px-7.75", "2xl": "md:px-11.75" },
  lg: { "none": "lg:px-0", "xs": "lg:px-0.75", "sm": "lg:px-1.75", "md": "lg:px-3.75", "lg": "lg:px-5.75", "xl": "lg:px-7.75", "2xl": "lg:px-11.75" },
};

export const borderedPaddingYClasses: Record<Breakpoint, Record<Space, string>> = {
  base: { "none": "py-0", "xs": "py-0.75", "sm": "py-1.75", "md": "py-3.75", "lg": "py-5.75", "xl": "py-7.75", "2xl": "py-11.75" },
  sm: { "none": "sm:py-0", "xs": "sm:py-0.75", "sm": "sm:py-1.75", "md": "sm:py-3.75", "lg": "sm:py-5.75", "xl": "sm:py-7.75", "2xl": "sm:py-11.75" },
  md: { "none": "md:py-0", "xs": "md:py-0.75", "sm": "md:py-1.75", "md": "md:py-3.75", "lg": "md:py-5.75", "xl": "md:py-7.75", "2xl": "md:py-11.75" },
  lg: { "none": "lg:py-0", "xs": "lg:py-0.75", "sm": "lg:py-1.75", "md": "lg:py-3.75", "lg": "lg:py-5.75", "xl": "lg:py-7.75", "2xl": "lg:py-11.75" },
};

// A divided Stack: each child gets half the gap above and below its content,
// so neighbouring rows sit a full gap apart with the hairline in the middle.
export const dividedGapClasses: Record<Breakpoint, Record<Space, string>> = {
  base: { "none": "*:py-0", "xs": "*:py-0.5", "sm": "*:py-1", "md": "*:py-2", "lg": "*:py-3", "xl": "*:py-4", "2xl": "*:py-6" },
  sm: { "none": "sm:*:py-0", "xs": "sm:*:py-0.5", "sm": "sm:*:py-1", "md": "sm:*:py-2", "lg": "sm:*:py-3", "xl": "sm:*:py-4", "2xl": "sm:*:py-6" },
  md: { "none": "md:*:py-0", "xs": "md:*:py-0.5", "sm": "md:*:py-1", "md": "md:*:py-2", "lg": "md:*:py-3", "xl": "md:*:py-4", "2xl": "md:*:py-6" },
  lg: { "none": "lg:*:py-0", "xs": "lg:*:py-0.5", "sm": "lg:*:py-1", "md": "lg:*:py-2", "lg": "lg:*:py-3", "xl": "lg:*:py-4", "2xl": "lg:*:py-6" },
};

export type StackDirection = "column" | "row";

export const directionClasses: Record<Breakpoint, Record<StackDirection, string>> = {
  base: { column: "flex-col", row: "flex-row" },
  sm: { column: "sm:flex-col", row: "sm:flex-row" },
  md: { column: "md:flex-col", row: "md:flex-row" },
  lg: { column: "lg:flex-col", row: "lg:flex-row" },
};

export type StackAlign = "start" | "center" | "end" | "stretch";

export const stackAlignClasses: Record<Breakpoint, Record<StackAlign, string>> = {
  base: { start: "items-start", center: "items-center", end: "items-end", stretch: "items-stretch" },
  sm: { start: "sm:items-start", center: "sm:items-center", end: "sm:items-end", stretch: "sm:items-stretch" },
  md: { start: "md:items-start", center: "md:items-center", end: "md:items-end", stretch: "md:items-stretch" },
  lg: { start: "lg:items-start", center: "lg:items-center", end: "lg:items-end", stretch: "lg:items-stretch" },
};

export const columnClasses: Record<Breakpoint, Record<1 | 2 | 3 | 4 | 5 | 6, string>> = {
  base: { 1: "grid-cols-1", 2: "grid-cols-2", 3: "grid-cols-3", 4: "grid-cols-4", 5: "grid-cols-5", 6: "grid-cols-6" },
  sm: { 1: "sm:grid-cols-1", 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-4", 5: "sm:grid-cols-5", 6: "sm:grid-cols-6" },
  md: { 1: "md:grid-cols-1", 2: "md:grid-cols-2", 3: "md:grid-cols-3", 4: "md:grid-cols-4", 5: "md:grid-cols-5", 6: "md:grid-cols-6" },
  lg: { 1: "lg:grid-cols-1", 2: "lg:grid-cols-2", 3: "lg:grid-cols-3", 4: "lg:grid-cols-4", 5: "lg:grid-cols-5", 6: "lg:grid-cols-6" },
};

function isPerBreakpoint<T>(value: Responsive<T>): value is Partial<Record<Breakpoint, T>> {
  return typeof value === "object" && value !== null;
}

/** The classes for a responsive value, from a breakpoint → value → class table. */
export function responsive<T extends string | number>(
  value: Responsive<T> | undefined,
  table: Record<Breakpoint, Record<T, string>>,
): string | undefined {
  if (value === undefined) return undefined;
  if (!isPerBreakpoint(value)) return table.base[value];
  return breakpoints
    .map((bp) => (value[bp] === undefined ? undefined : table[bp][value[bp] as T]))
    .filter(Boolean)
    .join(" ");
}
