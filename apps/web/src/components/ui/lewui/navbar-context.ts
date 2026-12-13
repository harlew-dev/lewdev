// Source: ui.harlew.com
// Component: navbar-context
// Version: 0.12.0

import { createContext } from "react";

// Where a navbar part renders: in the bar itself, or in the menu popup that
// holds the groups the bar has no room for. Links, buttons and menus take a
// full-width row form in the panel.
export type NavbarPlacement = "bar" | "panel";

export const NavbarPlacementContext = createContext<NavbarPlacement>("bar");

// Which slot group a part sits in. Groups in NavbarCenter collapse into the
// panel by default; elsewhere they opt in.
export type NavbarSlot = "start" | "center" | "end" | null;

export const NavbarSlotContext = createContext<NavbarSlot>(null);

export type NavbarCollapseState = {
  // Whether the bar moves collapsible groups into its panel at all.
  collapse: boolean;
  // The ids of the groups hidden from the bar, in bar order.
  hidden: readonly string[];
  // Each hidden group's place in the panel, which it portals its items into.
  slots: Readonly<Record<string, HTMLElement>>;
  // The slot groups clip what does not fit instead of overlapping: before
  // the bar is measured (on the server, and before hydration), and when
  // nothing fits even with every collapsible group hidden.
  clipSlots: boolean;
  // A plain row's groups clip theirs, when nothing fits.
  clipGroups: boolean;
};

export const NavbarCollapseContext = createContext<NavbarCollapseState | null>(
  null,
);
