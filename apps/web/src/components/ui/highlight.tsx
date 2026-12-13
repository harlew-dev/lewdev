// Source: ui.harlew.com
// Component: highlight
// Version: 0.12.0

import { createContext, useContext, useId, useState } from "react";
import { motion } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import {
  highlightTransition,
  useMotionTransition,
} from "@/lib/lewui/transitions";
export { highlightTransition };
// One background shared by a group of items (sidebar sections, tabs, menu
// items, select options) that slides to whichever item is hovered or
// focused. The group sits in its own LayoutGroup, so its `layoutId` never
// meets another group's.
//
// `last` is the item that had the highlight most recently. When the group is
// cleared (the pointer leaves), the highlight can stay there faded out, so
// the next item to take it slides it over from there.
type HighlightGroup = {
  active: string | null;
  last: string | null;
  setActive: (id: string | null) => void;
};
const HighlightContext = createContext<HighlightGroup | null>(null);
export const HighlightProvider = HighlightContext.Provider;
// The group's state, for the element that provides it (and clears it when
// the pointer leaves).
export function useHighlightGroup(): HighlightGroup {
  const [state, setState] = useState<{
    active: string | null;
    last: string | null;
  }>({ active: null, last: null });
  return {
    ...state,
    setActive: (id) =>
      setState((previous) =>
        previous.active === id
          ? previous
          : { active: id, last: id ?? previous.active ?? previous.last },
      ),
  };
}
// One item of the group: whether it has the highlight, whether it holds the
// faded-out highlight as the last item to have it, and how to take it.
// `grouped` is false outside a HighlightProvider.
export function useHighlight() {
  const group = useContext(HighlightContext);
  const id = useId();
  return {
    grouped: group !== null,
    active: group?.active === id,
    last: group !== null && group.active === null && group.last === id,
    activate: () => group?.setActive(id),
  };
}
// The sliding background. Render it inside the active item, which must be
// `relative`; `className` sets its colour (and stacking, where the item's
// content doesn't come after it). Forced-colours mode uses the system's own
// highlight instead. With `slide={false}` it's a plain background that stays
// put: for a panel still being positioned, where sliding would carry it in
// from wherever the panel first rendered. Switching to sliding remounts it in
// place, without animating. With `visible={false}` it fades out where it is,
// for the last item to have it, so the next item slides it over from there.
export function Highlight({
  className,
  slide = true,
  visible = true,
}: {
  className: string;
  slide?: boolean;
  visible?: boolean;
}) {
  const transition = useMotionTransition(highlightTransition);
  // The caller's classes come last, so they can inset or round it.
  const classes = cx(
    "absolute inset-0 rounded-item forced-colors:hidden",
    className,
  );
  if (!slide)
    return <span aria-hidden="true" data-slot="highlight" className={classes} />;
  return (
    <motion.span
      aria-hidden="true"
      data-slot="highlight"
      layoutId="highlight"
      data-hidden={visible ? undefined : ""}
      initial={false}
      animate={{ opacity: visible ? 1 : 0 }}
      transition={transition}
      className={classes}
    />
  );
}
