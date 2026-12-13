// Source: ui.harlew.com
// Component: text-styles
// Version: 0.12.0

// The size and tone classes Text and List share. Internal: not exported from
// the package entry.
export type TextSize = "xs" | "sm" | "base" | "lg";
export type TextTone =
  | "foreground"
  | "muted"
  | "subtle"
  | "danger"
  | "success"
  | "warning";
export type TextWeight = "regular" | "medium" | "semibold";
export type TextAlign = "start" | "center" | "end";

// Sizes come from the theme's type scale (--ui-text-*), a step larger below
// `sm`. xs is the floor: 12px at every width.
export const textSizes: Record<TextSize, string> = {
  xs: "text-(length:--ui-text-xs)/4",
  sm: "text-(length:--ui-text-sm)/6 sm:text-(length:--ui-text-xs)/5",
  base: "text-(length:--ui-text-base)/6 sm:text-(length:--ui-text-sm)/6",
  lg: "text-(length:--ui-text-lg)/7 sm:text-(length:--ui-text-base)/7",
};

export const textTones: Record<TextTone, string> = {
  foreground: "text-foreground",
  muted: "text-muted-foreground",
  subtle: "text-subtle-foreground",
  danger: "text-destructive-content",
  success: "text-success-content",
  warning: "text-warning-content",
};


// Logical, so `start` is the right edge in a right-to-left page.
export const textAligns: Record<TextAlign, string> = {
  start: "text-start",
  center: "text-center",
  end: "text-end",
};
