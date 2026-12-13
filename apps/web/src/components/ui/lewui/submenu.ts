// Source: ui.harlew.com
// Component: submenu
// Version: 0.12.0

import { createContext } from "react";

// Where every submenu panel opens, in Menu, ContextMenu and the AI menus
// (Composer's attach menu, ModelPicker): beside its row on the inline end,
// its first row level with the row. That is 6px off the parent panel's edge
// (whose 4px padding the row sits in) and 4px up for the panel's own padding.
export const submenuPlacement = {
  side: "inline-end",
  align: "start",
  sideOffset: 6,
  alignOffset: -4,
} as const;

// Whether a popup is a submenu's own panel. MenuSubmenu and
// ContextMenuSubmenu set it and every MenuPopup and ContextMenuPopup resets
// it, so a menu opened from inside a submenu's panel is a menu again.
export const SubmenuContext = createContext(false);
