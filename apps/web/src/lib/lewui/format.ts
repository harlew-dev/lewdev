// Source: ui.harlew.com
// Component: format
// Version: 0.12.0

// Dates are shown in UTC and en-US so server and browser render the same
// text, whoever reads them.
export function formatDate(
  value: string,
  style: "short" | "long" = "short",
): string {
  return new Date(value).toLocaleDateString(
    "en-US",
    style === "short"
      ? { month: "short", day: "numeric", timeZone: "UTC" }
      : { dateStyle: "long", timeZone: "UTC" },
  );
}
// A date and time, e.g. "Oct 30, 2026, 6:43 PM UTC".
export function formatDateTime(value: string): string {
  const text = new Date(value).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  return `${text} UTC`;
}
// A local calendar day, formatted for the reader's locale. Unlike formatDate,
// this is for a Date the page already holds at local midnight (a calendar
// pick), so it must not shift into UTC.
export function formatLocalDate(
  date: Date,
  locale?: string,
  options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
  },
): string {
  return new Intl.DateTimeFormat(locale, options).format(date);
}

// The order a locale writes a numeric day: most of the world is d/m/y, the
// US is m/d/y, and East Asia puts the year first.
function datePartOrder(locale?: string): ("year" | "month" | "day")[] {
  const parts = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(new Date(2024, 10, 23));
  return parts.flatMap((part) =>
    part.type === "year" || part.type === "month" || part.type === "day"
      ? [part.type]
      : [],
  );
}

// A typed local date, read in the locale's numeric order. Accepts an ISO
// y-m-d whatever the locale, or the locale's own d/m/y, m/d/y or y/m/d.
// Returns null for something that isn't a real day, so a field can keep the
// text while it is still being typed.
export function parseLocalDate(value: string, locale?: string): Date | null {
  const text = value.trim();
  if (!text) return null;
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) {
    return makeDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }
  const numbers = text.split(/\D+/).filter(Boolean).map(Number);
  if (numbers.length !== 3 || numbers.some((n) => !Number.isFinite(n)))
    return null;
  const order = datePartOrder(locale);
  const values = new Map(order.map((part, index) => [part, numbers[index]]));
  return makeDate(
    values.get("year") ?? 0,
    values.get("month") ?? 0,
    values.get("day") ?? 0,
  );
}

function makeDate(year: number, month: number, day: number): Date | null {
  if (!year || !month || !day) return null;
  // Date maps 0–99 to 1900–1999; a typed 26 means 2026.
  if (year < 100) year += 2000;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
    ? date
    : null;
}

// A number in en-US, with Intl options when a page needs them:
// 1,284; $1,284.00; 1.3K.
export function formatNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat("en-US", options).format(value);
}

// Up to two initials for an avatar, e.g. "Ada Lovelace" → "AL".
export function initials(name: string): string {
  return name
    .split(" ")
    .map((part) => part[0])
    .slice(0, 2)
    .join("");
}
