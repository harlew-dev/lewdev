// Source: ui.harlew.com
// Component: format-duration
// Version: 0.12.0

/**
 * A short, fixed-shape duration for meta lines and counters: `640ms` under a
 * second, `1.2s` under ten, `12s` under a minute and `1m 04s` beyond. The
 * seconds in the last form are padded so the width only changes on a new
 * minute; show it in tabular numerals so the digits do not shift as it ticks.
 */
export function formatDuration(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  // Round first, then pick the unit, so 999.6ms reads 1.0s and not 1000ms.
  const wholeMs = Math.round(safe);
  if (wholeMs < 1000) return `${wholeMs}ms`;
  const tenths = Math.round(safe / 100);
  if (tenths < 100) return `${(tenths / 10).toFixed(1)}s`;
  const seconds = Math.round(safe / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m ${String(rest).padStart(2, "0")}s`;
}
