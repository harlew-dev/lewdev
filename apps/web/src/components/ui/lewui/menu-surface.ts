// Source: ui.harlew.com
// Component: menu-surface
// Version: 0.12.0

import { useSyncExternalStore } from "react";

// Phones and touch screens get submenus as pages inside the one popup: a
// side-by-side submenu runs off a narrow screen, and hover means nothing.
const pagesQuery = "(pointer: coarse), (max-width: 639.98px)";

function subscribeToPages(onChange: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const query = window.matchMedia(pagesQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Whether the AI menus open submenus as pages (a phone or a touch screen). */
export function useMenuPages() {
  return useSyncExternalStore(
    subscribeToPages,
    () => window.matchMedia?.(pagesQuery).matches ?? false,
    () => false,
  );
}

// The popup surface. AI menus sit over a busy chat, so the theme's
// translucent popover is laid over an opaque base: the theme's tint still
// shows (an inverted menu stays dark), but nothing reads through it.
export const aiMenuSurface =
  "bg-background backdrop-blur-none [background-image:linear-gradient(var(--popover),var(--popover))] dark:bg-shade-800";
