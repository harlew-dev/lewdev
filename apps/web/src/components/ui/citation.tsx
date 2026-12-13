// Source: ui.harlew.com
// Component: citation
// Version: 0.12.0

import { cx } from "@/lib/lewui/cx";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { Icon } from "@/components/ui/icon";
import type { CitationSource } from "@/components/ui/source-utils";

// An 18px marker on the muted fill that lifts to the accent on hover, on
// keyboard focus and while its preview is open.
const chipClasses = [
  "inline-flex h-[18px] min-w-[18px] shrink-0 cursor-default items-center justify-center rounded-tag px-1",
  "bg-muted align-baseline text-[11px] leading-none font-medium text-muted-foreground tabular-nums",
  "transition-colors duration-(--ui-duration-press) ease-out",
  "hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground",
  "data-popup-open:bg-accent data-popup-open:text-foreground focus-visible:focus-ring",
].join(" ");

function Preview({ source }: { source: CitationSource }) {
  return (
    <span className="block text-start">
      <span className="block text-caption font-medium text-foreground">
        {source.title}
      </span>
      {source.domain && (
        <span className="mt-0.5 flex items-center gap-1.5 text-caption text-muted-foreground">
          <Icon name="globe" className="size-3" />
          {source.domain}
        </span>
      )}
      {source.mediaType && (
        <span className="mt-0.5 flex items-center gap-1.5 text-caption text-muted-foreground">
          <Icon name="document" className="size-3" />
          {source.mediaType}
        </span>
      )}
    </span>
  );
}

/**
 * A numbered chip that sits inline in streamed text. The number matches the
 * source's place in the message. A short hover or keyboard focus opens a
 * HoverCard preview, and inside `StreamingMarkdown` it also lights the
 * sentence it supports. A source that has not arrived yet renders as a
 * plain number.
 */
export function Citation({
  index,
  source,
  className,
}: {
  /** 1-based citation number, as it appears in the answer. */
  index: number;
  /** The source this chip points at, when it has arrived. */
  source?: CitationSource;
  className?: string;
}) {
  if (!source)
    return (
      <span
        data-slot="citation"
        data-state="pending"
        className={cx("align-baseline", className)}
      >
        [{index}]
      </span>
    );

  const label = `Source ${index}: ${source.title}${
    source.domain ? `, ${source.domain}` : ""
  }`;
  const shared = {
    "aria-label": label,
    "data-slot": "citation",
    "data-state": "ready",
    className: cx(chipClasses, className),
  };

  return (
    <HoverCard>
      <HoverCardTrigger
        render={
          source.url ? (
            <a {...shared} href={source.url} target="_blank" rel="noreferrer">
              {index}
            </a>
          ) : (
            <button {...shared} type="button">
              {index}
            </button>
          )
        }
      />
      <HoverCardContent side="top" sideOffset={6} className="w-64 p-3">
        <Preview source={source} />
      </HoverCardContent>
    </HoverCard>
  );
}
