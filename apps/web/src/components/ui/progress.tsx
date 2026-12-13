// Source: ui.harlew.com
// Component: progress
// Version: 0.12.0

import type { ReactNode } from "react";
import { Progress as BaseProgress } from "@base-ui/react/progress";
import { motion } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { springs, useMotionTransition } from "@/lib/lewui/transitions";
import type { Level } from "@/components/ui/badge";
import { levelFill } from "@/components/ui/lewui/level-fill";
import { RollingNumber } from "@/components/ui/rolling-number";

const trackClasses =
  "h-2 overflow-hidden rounded-round bg-foreground/5 dark:bg-foreground/10";

const metaClasses =
  "mb-2 flex items-baseline justify-between gap-4 text-sm/6";

// A part's colour: a chart series, a neutral grey, or a status fill. Each is a
// theme token, so the theme's `chart` setting recolours the parts.
export type ProgressColor =
  | "chart-1"
  | "chart-2"
  | "chart-3"
  | "chart-4"
  | "chart-5"
  | "neutral"
  | "primary"
  | "info"
  | "success"
  | "warning"
  | "destructive";

// One part of a bar of parts, in the same units as `max`.
export type ProgressSegment = {
  // Names the part in the value text; unique within the bar.
  label: string;
  value: number;
  // The part's colour; by default the next chart series, then neutral.
  color?: ProgressColor;
};

const colorFill: Record<ProgressColor, string> = {
  "chart-1": "bg-chart-1",
  "chart-2": "bg-chart-2",
  "chart-3": "bg-chart-3",
  "chart-4": "bg-chart-4",
  "chart-5": "bg-chart-5",
  neutral: "bg-muted-foreground",
  primary: "bg-primary",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
};

// The chart series in BarChart's order, never cycled: like a sixth series,
// a part past the fifth is neutral unless it names a colour.
const seriesOrder: readonly ProgressColor[] = [
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
];

function partColor(index: number, color?: ProgressColor): ProgressColor {
  return color ?? seriesOrder[index] ?? "neutral";
}

const percentFormat = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
});

// A share of max as a whole percentage; a part under 1% reads "<1%", not 0%.
function formatShare(share: number) {
  if (share > 0 && share < 0.01) return `<${percentFormat.format(0.01)}`;
  return percentFormat.format(share);
}

function amount(value: number) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * The dot beside a legend row, in the colour of the part at `index`: its
 * `color`, or the series colour the bar gives that place. Decoration; the
 * row names the part in words.
 */
export function ProgressSwatch({
  index,
  color,
  className,
}: {
  // The part's place in `segments`, from 0.
  index: number;
  // The part's `color`, when it names one.
  color?: ProgressColor;
  className?: string;
}) {
  const resolved = partColor(index, color);
  return (
    <span
      aria-hidden="true"
      data-slot="progress-swatch"
      data-color={resolved}
      className={cx(
        "inline-block size-2.5 shrink-0 rounded-xs",
        colorFill[resolved],
        className,
      )}
    />
  );
}

type ProgressCommonProps = {
  // The value that counts as complete, or the whole the parts are out of.
  max?: number;
  // A visible label above the bar, read as the progress bar's name.
  label?: ReactNode;
  // A slot on the right, such as “12 of 20 files”. Overrides the percentage.
  valueLabel?: ReactNode;
  // Show the formatted percentage on the right.
  showValue?: boolean;
  // Draw the percentage with RollingNumber instead of plain text.
  rolling?: boolean;
  "aria-label"?: string;
  "aria-valuetext"?: string;
  className?: string;
};

type ProgressValueProps = {
  // The current value, or null while the task has no measurable progress.
  value: number | null;
  segments?: never;
  // The fill's colour: ok, warn or critical. Write the level's word beside
  // the bar; colour is never the only signal.
  level?: Level;
};

type ProgressSegmentsProps = {
  // The parts, drawn in order from the start; the rest of the track is empty.
  segments: ProgressSegment[];
  value?: never;
  level?: never;
};

/**
 * How far a known task has got, as a bar to `max`. With `value={null}` it is
 * indeterminate and shows a travelling segment instead. A label and a value
 * slot sit above the bar; `rolling` puts the percentage in a RollingNumber.
 * The fill uses Meter's level colours and moves with `springs.panel`. With
 * `segments` the bar is a breakdown: each part in its own colour, a gap
 * between them, the total as the value and every part in the value text.
 */
export function Progress({
  value,
  segments,
  max = 100,
  label,
  valueLabel,
  showValue = false,
  rolling = false,
  level = "ok",
  "aria-label": ariaLabel,
  "aria-valuetext": ariaValueText,
  className,
}: ProgressCommonProps & (ProgressValueProps | ProgressSegmentsProps)) {
  const safeMax = max > 0 ? max : 100;
  const parts = segments ? layoutParts(segments, safeMax) : null;
  const total = parts
    ? parts.reduce((sum, part) => sum + part.drawn, 0)
    : value ?? null;
  const percent =
    total === null || !Number.isFinite(total)
      ? 0
      : Math.min(100, Math.max(0, (total / safeMax) * 100));
  const valueText =
    ariaValueText ??
    (parts
      ? `${formatShare(percent / 100)}: ${parts
          .map((part) => `${part.label} ${formatShare(part.value / safeMax)}`)
          .join(", ")}`
      : undefined);
  const showValueSlot = showValue || rolling || valueLabel !== undefined;
  const fillTransition = useMotionTransition(springs.panel);
  return (
    <BaseProgress.Root
      data-slot="progress"
      value={total}
      max={safeMax}
      aria-label={ariaLabel}
      getAriaValueText={valueText === undefined ? undefined : () => valueText}
      className={cx("w-full", className)}
    >
      {(label !== undefined || showValueSlot) && (
        <div data-slot="progress-meta" className={metaClasses}>
          <span className="min-w-0 truncate text-foreground">
            {label !== undefined && (
              <BaseProgress.Label>{label}</BaseProgress.Label>
            )}
          </span>
          {showValueSlot && (
            <span
              aria-hidden="true"
              className="shrink-0 text-muted-foreground tabular-nums"
            >
              {valueLabel ??
                (rolling && total !== null ? (
                  <RollingNumber
                    value={percent}
                    format={(number) => `${Math.round(number)}%`}
                  />
                ) : (
                  <BaseProgress.Value />
                ))}
            </span>
          )}
        </div>
      )}
      <BaseProgress.Track data-slot="progress-track" className={trackClasses}>
        {parts ? (
          <Parts parts={parts} />
        ) : total === null || !Number.isFinite(total) ? (
          <span
            data-slot="progress-indeterminate"
            className={cx(
              "block h-full w-1/3 rounded-round animate-progress",
              levelFill[level],
            )}
          />
        ) : (
          <motion.div
            data-slot="progress-fill"
            initial={false}
            animate={{ width: `${percent}%` }}
            transition={fillTransition}
            className={cx("h-full rounded-round", levelFill[level])}
          />
        )}
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}

type Part = {
  label: string;
  // The part's own value, for the value text.
  value: number;
  // What fits before max, for the bar and the total.
  drawn: number;
  share: number;
  color: ProgressColor;
};

// Each part's value, cut where the parts before it reach max.
function layoutParts(segments: ProgressSegment[], max: number): Part[] {
  let used = 0;
  return segments.map((segment, index) => {
    const value = amount(segment.value);
    const drawn = Math.min(value, max - used);
    used += drawn;
    return {
      label: segment.label,
      value,
      drawn,
      share: (drawn / max) * 100,
      color: partColor(index, segment.color),
    };
  });
}

// The parts side by side. Each after the first starts with a 2px gap inside
// its own width, transparent so the track shows through on any surface; the
// joins are square and the last part's end is round, as the single fill's.
function Parts({ parts }: { parts: Part[] }) {
  const transition = useMotionTransition(springs.panel);
  const first = parts.findIndex((part) => part.share > 0);
  let last = -1;
  parts.forEach((part, index) => {
    if (part.share > 0) last = index;
  });
  return (
    <div data-slot="progress-parts" className="flex h-full">
      {parts.map((part, index) => {
        const shown = part.share > 0;
        return (
          <motion.div
            key={part.label}
            data-slot="progress-part"
            data-color={part.color}
            initial={false}
            animate={{ width: `${part.share}%` }}
            transition={transition}
            className={cx(
              "h-full shrink-0 overflow-hidden",
              // Never too thin to see: 2px of colour after the gap.
              shown && (index === first ? "min-w-0.5" : "min-w-1"),
            )}
          >
            <span
              className={cx(
                "block h-full",
                index !== first && "ms-0.5",
                index === last && "rounded-e-round",
                colorFill[part.color],
              )}
            />
          </motion.div>
        );
      })}
    </div>
  );
}
