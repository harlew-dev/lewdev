// Source: ui.harlew.com
// Component: icon
// Version: 0.12.0

import type { JSX } from "react";
import { IconVariantProvider, useIconVariant } from "@/components/ui/lewui/icon-context";
import { iconData } from "@/components/ui/lewui/icon-data";
import {
  iconNames,
  iconVariants,
  type IconName,
  type IconProps,
  type IconSize,
  type IconVariant,
} from "@/components/ui/lewui/icon-names";
import { cx } from "@/lib/lewui/cx";
import { textTones, type TextTone } from "@/components/ui/lewui/text-styles";

export {
  iconNames,
  iconVariants,
  IconVariantProvider,
  useIconVariant,
  type IconName,
  type IconProps,
  type IconSize,
  type IconVariant,
};

// These outlines already have compact proportions in their path data.
const compactOutlines = new Set<IconName>([
  "chevron-left", "chevron-right", "chevron-up", "chevron-down",
  "chevron-up-down", "chevron-double-left", "chevron-double-right",
  "check", "close", "search",
]);

export function Icon({
  name,
  variant,
  size,
  tone,
  className,
  ...props
}: IconProps & {
  name: IconName;
  /** `outline` or `solid`. Without one, the theme's `iconVariant`. */
  variant?: IconVariant;
  /** Text's tones. Without one the icon takes the colour of the text around it. */
  tone?: TextTone;
}): JSX.Element {
  const themed = useIconVariant();
  const drawn = variant ?? themed;
  const outline = drawn === "outline";
  const drawings = iconData[name];
  // Outline is one 24 drawing at every size. Solid uses the size's own
  // drawing where there is one, and otherwise scales the 24 drawing.
  const wanted: IconSize = size ?? 16;
  const grid: IconSize = outline || !drawings.solid[wanted] ? 24 : wanted;
  const paths = outline ? drawings.outline : (drawings.solid[grid] ?? drawings.solid[24]);
  const outlineTransform = outline && !compactOutlines.has(name)
    ? "translate(1.5 1.5) scale(0.875)"
    : undefined;
  // Decorative unless labelled; a caller's aria-hidden wins either way.
  const labelled =
    props["aria-label"] !== undefined || props["aria-labelledby"] !== undefined;
  return (
    <svg
      data-slot="icon"
      data-variant={drawn}
      viewBox={`0 0 ${grid} ${grid}`}
      // `size` also sets the drawn size, unless a class sizes the icon.
      {...(size !== undefined ? { width: size, height: size } : {})}
      {...(outline
        ? {
            fill: "none",
            stroke: "currentColor",
            // base.css sets the theme's --ui-icon-stroke over this.
            strokeWidth: 1.5,
            strokeLinecap: "round" as const,
            strokeLinejoin: "round" as const,
          }
        : { fill: "currentColor" })}
      {...(labelled ? { role: "img" } : { "aria-hidden": true })}
      {...props}
      className={cx(tone && textTones[tone], className) || undefined}
    >
      {paths.map((d, index) => {
        // "!" marks even-odd, "~" a tint (see ../../icons/data.ts).
        const marks = /^[!~]*/.exec(d)![0];
        return (
          <path
            key={index}
            d={d.slice(marks.length)}
            transform={outlineTransform}
            {...(marks.includes("!")
              ? { fillRule: "evenodd" as const, clipRule: "evenodd" as const }
              : {})}
            {...(marks.includes("~") ? { opacity: 0.5 } : {})}
            // Keeps the stroke the same width in px at every size.
            {...(outline ? { vectorEffect: "non-scaling-stroke" } : {})}
          />
        );
      })}
    </svg>
  );
}
