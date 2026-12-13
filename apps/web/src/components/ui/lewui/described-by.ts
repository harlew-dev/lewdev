// Source: ui.harlew.com
// Component: described-by
// Version: 0.12.0

// Joins aria-describedby id lists in order, once each: a control inside a
// Field reads the Field's description and error first, then any ids it was
// given, even when those repeat the Field's own.
export function joinDescribedBy(
  ...lists: (string | undefined)[]
): string | undefined {
  const ids = new Set(lists.flatMap((list) => list?.split(/\s+/) ?? []));
  ids.delete("");
  return ids.size ? [...ids].join(" ") : undefined;
}
