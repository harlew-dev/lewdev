// Source: ui.harlew.com
// Component: rolling-number
// Version: 0.12.0

import { useMemo } from "react";
import { motion, useReducedMotion } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { formatNumber } from "@/lib/lewui/format";
import { springs } from "@/lib/lewui/transitions";

const digitColumn = Array.from({ length: 10 }, (_, index) => index);

function defaultFormat(value: number): string {
  return formatNumber(value);
}

// One decimal place of the odometer: a window over the ten digits, moved to
// the current one. With reduced motion the digit is drawn straight, with no
// second set of digits to roll through.
function Digit({ digit, reduce }: { digit: number; reduce: boolean }) {
  if (reduce) {
    return (
      <span
        data-slot="rolling-digit"
        className="inline-flex w-[1ch] justify-center"
      >
        {digit}
      </span>
    );
  }
  return (
    <span
      data-slot="rolling-digit"
      className="relative inline-flex h-[1em] w-[1ch] items-start justify-center overflow-hidden leading-[1em]"
    >
      <motion.span
        data-slot="rolling-digit-strip"
        aria-hidden="true"
        initial={false}
        animate={{ y: `${-digit * 10}%` }}
        transition={springs.morph}
        className="flex h-[10em] flex-col"
      >
        {digitColumn.map((number) => (
          <span
            key={number}
            className="flex h-[1em] w-full items-center justify-center leading-[1em]"
          >
            {number}
          </span>
        ))}
      </motion.span>
    </span>
  );
}

/**
 * A number whose digits roll vertically to their next value, like an
 * odometer. It keeps tabular figures and a fixed cell per digit, so the line
 * does not jitter as values change. Screen readers hear the formatted value
 * once, not ten digits per column. Under reduced motion the digits change
 * without rolling.
 */
export function RollingNumber({
  value,
  format = defaultFormat,
  className,
}: {
  value: number;
  // How to turn the number into text. Defaults to en-US grouping; pass
  // `formatNumber` with Intl options for currency, percent or compact.
  format?: (value: number) => string;
  className?: string;
}) {
  const reduce = useReducedMotion() ?? false;
  const formatted = useMemo(() => format(value), [format, value]);
  return (
    <span
      data-slot="rolling-number"
      className={cx(
        "inline-flex max-w-full items-baseline whitespace-nowrap tabular-nums leading-none",
        className,
      )}
    >
      <span aria-hidden="true" className="inline-flex items-baseline">
        {/* Keyed from the right, by place value, so 999 → 1,000 rolls each
            column instead of shifting every digit one place along. */}
        {Array.from(formatted).map((character, index, all) =>
          /\d/.test(character) ? (
            <Digit
              key={all.length - index}
              digit={Number(character)}
              reduce={reduce}
            />
          ) : (
            <span key={all.length - index}>{character}</span>
          ),
        )}
      </span>
      <span className="sr-only">{formatted}</span>
    </span>
  );
}
