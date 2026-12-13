// Source: ui.harlew.com
// Component: icon-context
// Version: 0.12.0

// The default icon variant, kept apart from the icon data so the theme entry
// can provide it without loading every drawing.
import { createContext, useContext, type JSX, type ReactNode } from "react";
import type { IconVariant } from "@/components/ui/lewui/icon-names";

const IconVariantContext = createContext<IconVariant>("outline");

/**
 * Sets the variant every `Icon` inside uses when it has no `variant` of its
 * own. `ThemeProvider` mounts one with the theme's `iconVariant`; an app that
 * only uses the static CSS theme mounts its own.
 */
export function IconVariantProvider({
  variant,
  children,
}: {
  variant: IconVariant;
  children?: ReactNode;
}): JSX.Element {
  return (
    <IconVariantContext.Provider value={variant}>
      {children}
    </IconVariantContext.Provider>
  );
}

export function useIconVariant(): IconVariant {
  return useContext(IconVariantContext);
}
