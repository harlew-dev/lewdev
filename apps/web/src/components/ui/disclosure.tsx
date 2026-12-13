// Source: ui.harlew.com
// Component: disclosure
// Version: 0.12.0

import { Collapsible } from "@base-ui/react/collapsible";
import type { ReactNode } from "react";
import { cx } from "@/lib/lewui/cx";
import { Icon } from "@/components/ui/icon";
// One collapsible item on Base UI's Collapsible: a full-width header button
// (the title, an optional line of `summary` beside it, and a chevron that
// turns) over a panel whose height animates, collapsed unless `defaultOpen`.
// The trigger is announced as expanded or collapsed, and a closed panel stays
// mounted but hidden. Lists of them are separated by a rule (`divide-y` on
// the wrapper); `bordered` draws a card of its own.
export function Disclosure({
  title,
  summary,
  defaultOpen = false,
  bordered = false,
  className,
  children,
}: {
  title: ReactNode;
  // Read beside the title, e.g. a badge or "3 signals".
  summary?: ReactNode;
  defaultOpen?: boolean;
  bordered?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Collapsible.Root
      defaultOpen={defaultOpen}
      data-slot="disclosure"
      className={cx(
        bordered &&
          "rounded-container border border-border px-4",
        className,
      )}
    >
      <Collapsible.Trigger className="group flex w-full cursor-default items-center justify-between gap-4 py-3 text-start focus-visible:focus-ring">
        <span className="min-w-0 text-base/6 font-medium text-foreground sm:text-sm/6">
          {title}
        </span>
        <span className="flex shrink-0 items-center gap-3 text-sm/6 text-muted-foreground">
          {summary}
          <Icon
            name="chevron-down"
            aria-hidden="true"
            className="size-4 transition-transform duration-(--ui-duration-menu) ease-out group-data-panel-open:rotate-180"
          />
        </span>
      </Collapsible.Trigger>
      <Collapsible.Panel
        keepMounted
        className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-(--ui-duration-menu) ease-out data-ending-style:h-0 data-starting-style:h-0 data-ending-style:opacity-0 data-starting-style:opacity-0"
      >
        <div className="pb-4">{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
