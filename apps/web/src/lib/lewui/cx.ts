// Source: ui.harlew.com
// Component: cx
// Version: 0.12.0

import { extendTailwindMerge } from "tailwind-merge";

// tailwind-merge, taught the theme's own utilities (theme.css) so a
// conflicting className replaces a component's class instead of racing it:
// <Button className="rounded-none"> drops rounded-control.
const merge = extendTailwindMerge<"focus-ring">({
  extend: {
    theme: {
      radius: ["selector", "tag", "control", "item", "panel", "container", "dialog"],
      shadow: ["surface", "control", "overlay"],
      font: ["heading"],
      text: ["display", "title", "heading", "body", "ui", "caption", "field"],
    },
    classGroups: {
      "focus-ring": ["focus-ring"],
    },
  },
});

// Joins conditional Tailwind class names, skipping falsy entries; later
// classes win over earlier ones that set the same property.
export function cx(...classes: Array<string | false | null | undefined>) {
  return merge(classes);
}
