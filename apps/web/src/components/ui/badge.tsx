// Source: ui.harlew.com
// Component: badge
// Version: 0.12.0

import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { cx } from "@/lib/lewui/cx";
import { HitArea } from "@/components/ui/lewui/hit-area";
import { useInteractive } from "@/lib/lewui/interactive";
import { Icon } from "@/components/ui/icon";

export type BadgeTone =
  | "neutral"
  | "primary"
  | "success"
  | "warning"
  | "danger"
  | "info";

export type BadgeHue =
  | "green"
  | "lime"
  | "amber"
  | "purple"
  | "pink"
  | "red"
  | "rose";

export type BadgeProps = ComponentPropsWithoutRef<"span"> & {
  tone?: BadgeTone;
  // A categorical hue; wins over tone when both are given.
  hue?: BadgeHue;
  onRemove?: () => void;
  removeLabel?: string;
  // A disabled badge's remove button is disabled too.
  disabled?: boolean;
};

const boxClasses = [
  "inline-flex max-w-full min-w-6 items-center justify-center whitespace-nowrap rounded-tag ps-1.5 pe-1.5 py-0.5",
  "text-sm/5 font-medium sm:text-xs/5",
  "forced-colors:[outline-style:solid] forced-colors:outline-1",
].join(" ");

const toneClasses: Record<BadgeTone, string> = {
  neutral:
    "bg-shade-600/10 text-shade-700 [data-hover_&]:bg-shade-600/20 dark:bg-foreground/5 dark:text-shade-400 dark:[data-hover_&]:bg-foreground/10",
  primary:
    "bg-primary/15 text-primary-content [data-hover_&]:bg-primary/25 dark:bg-primary/25 dark:[data-hover_&]:bg-primary/35",
  success:
    "bg-success-400/20 text-success-700 [data-hover_&]:bg-success-400/30 dark:bg-success-400/10 dark:text-success-300 dark:[data-hover_&]:bg-success-400/15",
  warning:
    "bg-warning-400/20 text-warning-700 [data-hover_&]:bg-warning-400/30 dark:bg-warning-400/10 dark:text-warning-400 dark:[data-hover_&]:bg-warning-400/15",
  danger:
    "bg-danger-500/15 text-danger-700 [data-hover_&]:bg-danger-500/25 dark:bg-danger-500/10 dark:text-danger-400 dark:[data-hover_&]:bg-danger-500/20",
  info: "bg-info-500/15 text-info-700 [data-hover_&]:bg-info-500/25 dark:bg-info-500/10 dark:text-info-400 dark:[data-hover_&]:bg-info-500/20",
};

// The fixed hues are Tailwind's palette values by design: a categorical label
// stays the same colour whatever the theme. theme-lint-ignore-start
const hueClasses: Record<BadgeHue, string> = {
  green:
    "bg-green-500/15 text-green-700 [data-hover_&]:bg-green-500/25 dark:bg-green-500/10 dark:text-green-400 dark:[data-hover_&]:bg-green-500/20",
  red: "bg-red-500/15 text-red-700 [data-hover_&]:bg-red-500/25 dark:bg-red-500/10 dark:text-red-400 dark:[data-hover_&]:bg-red-500/20",
  purple:
    "bg-purple-500/15 text-purple-700 [data-hover_&]:bg-purple-500/25 dark:bg-purple-500/15 dark:text-purple-400 dark:[data-hover_&]:bg-purple-500/20",
  pink: "bg-pink-400/15 text-pink-700 [data-hover_&]:bg-pink-400/25 dark:bg-pink-400/10 dark:text-pink-400 dark:[data-hover_&]:bg-pink-400/20",
  rose: "bg-rose-400/15 text-rose-700 [data-hover_&]:bg-rose-400/25 dark:bg-rose-400/10 dark:text-rose-400 dark:[data-hover_&]:bg-rose-400/20",
  lime: "bg-lime-400/20 text-lime-700 [data-hover_&]:bg-lime-400/30 dark:bg-lime-400/10 dark:text-lime-300 dark:[data-hover_&]:bg-lime-400/15",
  amber:
    "bg-amber-400/20 text-amber-700 [data-hover_&]:bg-amber-400/30 dark:bg-amber-400/10 dark:text-amber-400 dark:[data-hover_&]:bg-amber-400/15",
};
// theme-lint-ignore-end

export const Badge = forwardRef<HTMLSpanElement, BadgeProps>(function Badge(
  {
    tone = "neutral",
    hue,
    onRemove,
    removeLabel = "Remove",
    disabled = false,
    className,
    children,
    ...props
  },
  ref,
) {
  const interactive = useInteractive<HTMLButtonElement>({});
  return (
    <span
      ref={ref}
      data-slot="badge"
      {...props}
      data-disabled={disabled ? "" : undefined}
      className={cx(
        boxClasses,
        "gap-1.5",
        hue ? hueClasses[hue] : toneClasses[tone],
        onRemove && "pe-0.5",
        disabled && "opacity-50",
        className,
      )}
    >
      {children}
      {onRemove && (
        <button
          type="button"
          data-slot="badge-remove"
          aria-label={removeLabel}
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onTouchEnd={(event) => event.stopPropagation()}
          {...interactive}
          className={[
            "relative flex size-5 shrink-0 cursor-default items-center justify-center rounded-[calc(var(--ui-radius-selector)-1px)] sm:size-4",
            "opacity-70 data-hover:bg-foreground/10 data-hover:opacity-100 data-focus:opacity-100 data-active:bg-foreground/15",
            "focus:outline-hidden data-focus:outline-2 data-focus:outline-ring",
            "disabled:pointer-events-none disabled:opacity-50",
          ].join(" ")}
        >
          <HitArea>
            <Icon
              name="close"
              aria-hidden="true"
              className="size-4 sm:size-3.5"
            />
          </HitArea>
        </button>
      )}
    </span>
  );
});

export type Level = "ok" | "warn" | "critical";

const levelWords: Record<Level, string> = {
  ok: "OK",
  warn: "Warning",
  critical: "Critical",
};

const levelClasses: Record<Level, string> = {
  ok: "bg-success-400/20 text-success-800 dark:bg-success-400/10 dark:text-success-300",
  warn: "bg-warning-400/20 text-warning-800 dark:bg-warning-400/10 dark:text-warning-300",
  critical:
    "bg-danger-500/15 text-danger-800 dark:bg-danger-500/15 dark:text-danger-300",
};

const levelIcons: Record<Level, "success" | "warning" | "alert"> = {
  ok: "success",
  warn: "warning",
  critical: "alert",
};

export function levelWord(level: Level): string {
  return levelWords[level];
}

// A level always carries its word and an icon, never colour alone.
export function LevelBadge({
  level,
  className,
}: {
  level: Level;
  className?: string;
}) {
  return (
    <span
      data-slot="level-badge"
      className={cx(
        boxClasses,
        "gap-1",
        levelClasses[level],
        className,
      )}
    >
      <Icon
        name={levelIcons[level]}
        aria-hidden="true"
        className="size-4 shrink-0 sm:size-3.5"
      />
      {levelWord(level)}
    </span>
  );
}
