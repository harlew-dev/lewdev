// Source: ui.harlew.com
// Component: page-header
// Version: 0.12.0

import type { ReactNode } from "react";
import { Heading } from "@/components/ui/heading";
import { Icon } from "@/components/ui/icon";
import { Link } from "@/components/ui/link";
import { Text } from "@/components/ui/text";

// The top of a page: an optional link back to the list the
// page belongs to, the title with `meta` beside it (a status badge), a line
// of description under it, and the page's actions on the right of the title
// row (wrapping below it on phones).
export function PageHeader({
  title,
  description,
  meta,
  actions,
  back,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  // Beside the title: badges, a status.
  meta?: ReactNode;
  // Buttons, or a ⋯ menu, for the whole page.
  actions?: ReactNode;
  // The page above this one: `{ href: "/clusters", label: "Clusters" }`.
  back?: { href: string; label: string };
  className?: string;
}) {
  return (
    <div data-slot="page-header" className={className}>
      {back && (
        <Link
          href={back.href}
          data-slot="page-header-back"
          className="mb-4 inline-flex items-center gap-2 rounded-tag text-sm/6 text-muted-foreground data-hover:text-foreground"
        >
          <Icon
            name="chevron-left"
            className="size-4 text-shade-400 rtl:-scale-x-100 dark:text-shade-500"
          />
          {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Heading
              data-slot="page-header-title"
              className="min-w-0 break-words"
            >
              {title}
            </Heading>
            {meta}
          </div>
          {description && <Text className="mt-2">{description}</Text>}
        </div>
        {actions && (
          <div
            data-slot="page-header-actions"
            className="flex flex-wrap items-center gap-3"
          >
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}
