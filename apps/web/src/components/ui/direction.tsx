// Source: ui.harlew.com
// Component: direction
// Version: 0.12.0

import { DirectionProvider as BaseDirectionProvider } from "@base-ui/react/direction-provider";
import { useSyncExternalStore, type ReactNode } from "react";

// Base UI doesn't read `dir` from the page: its popups' placement
// (`align="start"`, a submenu's side), arrow-key order, sliders and scroll
// areas take the direction from its DirectionProvider. LinkProvider mounts
// one with `<html dir>`, so an app that sets `dir` on <html> gets the rest.

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["dir"],
  });
  return () => observer.disconnect();
}

const documentDirection = (): "ltr" | "rtl" =>
  document.documentElement.dir.toLowerCase() === "rtl" ? "rtl" : "ltr";

// "ltr" on the server and while hydrating, then <html dir>, followed as it
// changes.
export function useDocumentDirection(): "ltr" | "rtl" {
  return useSyncExternalStore(subscribe, documentDirection, () => "ltr");
}

// The direction lewui's Base UI parts use inside a subtree, such as a
// right-to-left panel in a left-to-right page. Set the same `dir` on the
// subtree's element, so its CSS mirrors too.
export function DirectionProvider({
  dir,
  children,
}: {
  dir: "ltr" | "rtl";
  children: ReactNode;
}) {
  return (
    <BaseDirectionProvider direction={dir}>{children}</BaseDirectionProvider>
  );
}
