// Source: ui.harlew.com
// Component: page-content
// Version: 0.12.0

import type { ComponentPropsWithoutRef } from "react";
import { cx } from "@/lib/lewui/cx";

export const pageContentPadding = "p-6 lg:p-10";

const edgePadding = {
  top: "pt-6 lg:pt-10",
  end: "pe-6 lg:pe-10",
  bottom: "pb-6 lg:pb-10",
  start: "ps-6 lg:ps-10",
};

export type PageContentProps = ComponentPropsWithoutRef<"div"> & {
  /** Edges that receive standard page padding. Omit to pad all four. */
  padding?: readonly (keyof typeof edgePadding)[];
};

/** Apply the layout's responsive page padding to an individual section. */
export function PageContent({ padding, className, ...props }: PageContentProps) {
  return (
    <div
      {...props}
      data-slot="page-content"
      className={cx(
        "w-full min-w-0",
        padding === undefined ? pageContentPadding : padding.map((edge) => edgePadding[edge]).join(" "),
        className,
      )}
    />
  );
}
