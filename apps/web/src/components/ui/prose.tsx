// Source: ui.harlew.com
// Component: prose
// Version: 0.12.0

import type { ComponentPropsWithoutRef } from "react";

// Long-form text whose elements come without classes: rendered markdown,
// documentation, a changelog. src/styles/prose.css styles its elements in the
// zinc palette, light and dark, scoped to this component and stopping at
// `data-not-prose`.
export function Prose({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return <div {...props} data-slot="prose" className={className} />;
}
