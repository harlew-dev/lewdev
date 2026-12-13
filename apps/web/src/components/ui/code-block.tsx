// Source: ui.harlew.com
// Component: code-block
// Version: 0.12.0

import { useReducedMotion } from "motion/react";
import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cx } from "@/lib/lewui/cx";
import { useHighlight, type HighlightLine } from "@/lib/lewui/syntax";
import { Clickable } from "@/components/ui/clickable";
import { CopyFailure, useCopy } from "@/components/ui/copy-button";
import { HighlightedTokens } from "@/components/ui/lewui/highlighted-code";
import { HitArea } from "@/components/ui/lewui/hit-area";
import { revealStart, useClamp } from "@/components/ui/lewui/use-clamp";
import { Icon } from "@/components/ui/icon";
import { Tooltip } from "@/components/ui/tooltip";

// Fewer hidden lines than this show in full rather than behind a button.
const minHiddenLines = 4;

// A block of code with a copy button that answers "Copied" like
// CopyButton. `code` is what gets copied; pass `children` to render
// something richer than the plain text (a markdown-rendered <code>
// element).
//
// With highlighting enabled (`enableHighlighting`, from
// `@harlew-dev/lewui/highlight`), `highlight` names the grammar to colour
// the code with; without it, a `language` that names a grammar does. The
// colours are the theme's --syntax-* tokens; until the grammar loads, or
// for one it doesn't know, the code renders plain.
//
// By default the block is dark in both themes and the copy button sits in
// its corner. `variant="light"` puts the code on the theme's muted fill
// inside a border instead, for code inside an answer or an article. Giving
// `language` adds a header row: the label at the start, a "Copy" button at
// the end. `streaming` keeps that Copy disabled while the code is still
// being written.
//
// `wrap` wraps long lines instead of scrolling sideways. `clamp={8}` shows
// only the first 8 lines of long code, fading out under a small Show more
// button in the bottom corner; copying always copies all of it.
export function CodeBlock({
  code,
  label = "Copy code",
  language,
  highlight,
  variant = "dark",
  streaming = false,
  wrap = false,
  clamp,
  moreLabel = "Show more",
  lessLabel = "Show less",
  className,
  children,
}: {
  code: string;
  label?: string;
  /** Show a header with this label and Copy. An empty string shows Copy alone. */
  language?: string;
  /** The grammar to highlight with (`tsx`), over `language`. An empty string turns highlighting off. */
  highlight?: string;
  variant?: "dark" | "light";
  /** The code is still arriving: the header's Copy is disabled. */
  streaming?: boolean;
  /** Wrap long lines and break long tokens instead of scrolling sideways. */
  wrap?: boolean;
  /** Show only this many lines of long code, behind Show more. */
  clamp?: number;
  moreLabel?: string;
  lessLabel?: string;
  className?: string;
  children?: ReactNode;
}) {
  const copy = useCopy(code);
  // Children are the app's own rendering, so they are never highlighted.
  const highlighted = useHighlight(
    code,
    children === undefined || children === null ? (highlight ?? language) : undefined,
  );
  const dark = variant === "dark";
  const header = language !== undefined;
  const lines = clamp !== undefined && clamp > 0 ? Math.floor(clamp) : 0;
  const [expanded, setExpanded] = useState(false);
  const reduce = useReducedMotion() ?? false;
  const contentId = `${useId()}-code`;
  const root = useRef<HTMLDivElement>(null);
  const pre = useRef<HTMLPreElement>(null);
  const { box, inner, probe, overflowing, clamped, masked } = useClamp({
    expanded,
    reduce,
    lines,
    // Clamp only when enough lines would hide: the probe is the top padding
    // and `lines` lines, the <pre> those plus the rest, its bottom padding
    // and any scrollbar.
    overflows: (clampHeight) => {
      const node = pre.current;
      if (!node) return false;
      const style = getComputedStyle(node);
      const padTop = parseFloat(style.paddingTop) || 0;
      const padBottom = parseFloat(style.paddingBottom) || 0;
      const scrollbar = node.offsetHeight - node.clientHeight;
      const lineHeight = (clampHeight - padTop) / lines;
      if (!(lineHeight > 0)) return false;
      const hidden =
        (node.getBoundingClientRect().height - clampHeight - padBottom - scrollbar) /
        lineHeight;
      return hidden > minHiddenLines - 0.5;
    },
  });
  const toggle = () => {
    if (expanded) revealStart(root.current, reduce);
    setExpanded(!expanded);
  };
  // Without a header, wrapped lines flow under the copy button but for the
  // first, which a float keeps clear of it.
  const floatCopy = wrap && !header;
  return (
    // The block draws the background; the code scrolls in a <pre>. Without
    // a header, the copy button sits over the <pre>'s top end corner, where
    // the code fades out.
    <div
      ref={root}
      data-slot="code-block"
      data-variant={variant}
      className={cx(
        "relative rounded-container",
        // The dark syntax colours, as the surface is dark in both themes.
        // A 1px border, like the light block's, rather than a ring, so the
        // edge stays even at a fractional zoom; it shows only in dark mode.
        dark && "syntax-dark border border-transparent bg-shade-950 dark:border-foreground/10",
        // The code surface is dark in both themes.
        // theme-lint-ignore-next-line
        dark && "dark:bg-black/40",
        !dark && "border border-border bg-muted",
        className,
      )}
    >
      {header && (
        <div
          data-slot="code-block-header"
          className={cx(
            "flex h-9 items-center justify-between gap-3 border-b ps-4 pe-1.5",
            dark
              ? // A hairline on the always-dark surface.
                // theme-lint-ignore-next-line
                "border-white/10"
              : "border-border",
          )}
        >
          <span
            data-slot="code-block-language"
            className={cx(
              "min-w-0 truncate font-mono text-caption",
              dark ? "text-shade-400" : "text-muted-foreground",
            )}
          >
            {language}
          </span>
          <Tooltip
            content={
              streaming ? (
                "Still writing"
              ) : copy.copied ? (
                <span aria-hidden="true">Copied</span>
              ) : (
                "Copy"
              )
            }
            open={!streaming && copy.open}
          >
            <Clickable
              aria-label={label}
              aria-disabled={streaming || undefined}
              onClick={() => {
                if (!streaming) void copy.copy();
              }}
              data-slot="code-block-copy"
              className={cx(
                "flex h-7 items-center gap-1.5 rounded-control px-control-2 text-caption data-focus:outline-2 data-focus:outline-ring *:data-[slot=icon]:size-3.5 *:shrink-0 aria-disabled:opacity-50",
                dark && "text-shade-400",
                // Light ink on the always-dark surface.
                // theme-lint-ignore-next-line
                dark && "not-aria-disabled:data-hover:bg-white/10 not-aria-disabled:data-hover:text-white",
                !dark &&
                  "text-muted-foreground not-aria-disabled:data-hover:bg-accent not-aria-disabled:data-hover:text-foreground",
              )}
            >
              <Icon name={copy.copied ? "check" : "copy"} />
              <span aria-hidden="true">{copy.copied ? "Copied" : "Copy"}</span>
            </Clickable>
          </Tooltip>
        </div>
      )}
      <div data-slot="code-block-body" className="relative">
        <div
          ref={box}
          id={contentId}
          data-slot="code-block-content"
          data-clamped={clamped ? "" : undefined}
          data-masked={masked ? "" : undefined}
          style={
            lines
              ? ({
                  // The top padding and `lines` lines of code.
                  "--code-block-clamp": `calc(${header ? "0.875rem" : "1rem"} + ${lines} * 1lh)`,
                } as CSSProperties)
              : undefined
          }
          className={cx(
            "relative",
            "data-clamped:max-h-(--code-block-clamp) data-clamped:overflow-hidden",
            // The bottom fades out under the Show more button, on any surface.
            "data-masked:[mask-image:linear-gradient(to_bottom,black_calc(100%_-_3rem),transparent)]",
            dark
              ? "text-sm/6 text-shade-100"
              : "text-caption/6 text-shade-800 dark:text-shade-200",
          )}
        >
          {lines > 0 && (
            <span
              ref={probe}
              aria-hidden="true"
              data-slot="code-block-probe"
              className="pointer-events-none invisible absolute start-0 top-0 h-(--code-block-clamp) w-0"
            />
          )}
          <div ref={inner}>
            {/* Code reads left to right in any page: a right-to-left page would
                otherwise reorder its punctuation and align it to the right. */}
            <pre
              ref={pre}
              data-slot="code-block-pre"
              data-wrap={wrap ? "" : undefined}
              dir="ltr"
              className={cx(
                "overflow-x-auto [tab-size:2]",
                wrap && "whitespace-pre-wrap [overflow-wrap:anywhere]",
                // Open, the Show less button overlays the code's bottom
                // corner, as it does the fade while clamped.
                header ? "px-4 py-3.5" : floatCopy ? "p-4" : "py-4 ps-4 pe-16",
                // Without a header, the <pre> (and its scrollbar) runs the block's
                // full width under the transparent copy button. A mask fades the
                // code out in the button's corner, on any surface, and the end
                // padding lets a long line scroll clear of it. The button is at the
                // right even in a right-to-left page, so the mask is too.
                !header &&
                  !floatCopy &&
                  "[mask-image:linear-gradient(to_left,transparent_3rem,black_4rem),linear-gradient(to_bottom,transparent_3rem,black_3rem)]",
              )}
            >
              {floatCopy && (
                // Wrapped, only the first line stops short of the copy button.
                <span
                  aria-hidden="true"
                  data-slot="code-block-copy-space"
                  className="float-end h-[1lh] w-8"
                />
              )}
              {children ?? (
                <code>{highlighted ? <HighlightedLines lines={highlighted} /> : code}</code>
              )}
            </pre>
          </div>
        </div>
        {overflowing && (
          <div
            data-slot="code-block-toggle"
            // In the bottom corner under the copy button's, at the code's line
            // ends: the right, even in a right-to-left page.
            // eslint-disable-next-line lewui/logical-direction -- beside the code's line ends, and the code is always dir="ltr"
            className="absolute right-2 bottom-2"
          >
            <Clickable
              aria-expanded={expanded}
              aria-controls={contentId}
              onClick={toggle}
              className={cx(
                "relative flex h-7 items-center gap-1 rounded-control border ps-1.5 pe-2 text-caption font-medium shadow-control backdrop-blur-(--ui-popover-blur)",
                "transition-colors duration-(--ui-duration-press) ease-out data-focus:outline-2 data-focus:outline-ring",
                "*:data-[slot=icon]:size-3.5 *:data-[slot=icon]:shrink-0",
                // Dark glass with white ink over the always-dark code.
                // theme-lint-ignore-next-line
                dark && "border-white/10 bg-shade-800/85 text-white data-hover:bg-shade-700/95",
                !dark &&
                  "border-border bg-background/90 text-foreground data-hover:bg-background",
              )}
            >
              <HitArea>
                <Icon
                  name="chevron-down"
                  aria-hidden="true"
                  className={cx(
                    "transition-transform duration-(--ui-duration-menu) ease-out",
                    expanded && "rotate-180",
                  )}
                />
                {/* Both labels share one cell, so the width never jumps. */}
                <span className="inline-grid">
                  <span
                    aria-hidden={expanded || undefined}
                    className={cx("col-start-1 row-start-1", expanded && "invisible")}
                  >
                    {moreLabel}
                  </span>
                  <span
                    aria-hidden={!expanded || undefined}
                    className={cx("col-start-1 row-start-1", !expanded && "invisible")}
                  >
                    {lessLabel}
                  </span>
                </span>
              </HitArea>
            </Clickable>
          </div>
        )}
      </div>
      {!header && (
        <div
          // The button is transparent, over the corner where the <pre> fades
          // its code out, so no code shows beneath it. It stays at the right in a
          // right-to-left page too: the code is left to right, so that is the
          // end of its lines, and the left would cover the start of the
          // first one.
          // eslint-disable-next-line lewui/logical-direction -- beside the code's line ends, and the code is always dir="ltr"
          className="absolute top-2.5 right-2.5"
        >
          <Tooltip
            content={copy.copied ? <span aria-hidden="true">Copied</span> : "Copy"}
            open={copy.open}
          >
            <Clickable
              aria-label={label}
              onClick={() => void copy.copy()}
              data-slot="code-block-copy"
              className={cx(
                "flex size-8 items-center justify-center rounded-control data-focus:outline-2 data-focus:outline-ring *:size-4",
                dark && "text-shade-400",
                // Light ink on the always-dark surface.
                // theme-lint-ignore-next-line
                dark && "data-hover:bg-white/10 data-hover:text-white",
                !dark &&
                  "text-muted-foreground data-hover:bg-accent data-hover:text-foreground",
              )}
            >
              {copy.copied ? (
                <Icon name="check" />
              ) : (
                <Icon name="copy" />
              )}
            </Clickable>
          </Tooltip>
        </div>
      )}
      <span role="status" className="sr-only">
        {copy.announced}
      </span>
      <CopyFailure copy={copy} className="mt-2">
        Couldn’t copy. Select the code and copy it instead.
      </CopyFailure>
    </div>
  );
}

// Highlighted lines, joined by newlines, so the text is `code` exactly.
function HighlightedLines({ lines }: { lines: HighlightLine[] }) {
  return (
    <>
      {lines.map((line, index) => (
        <span key={index}>
          <HighlightedTokens tokens={line} />
          {index < lines.length - 1 ? "\n" : null}
        </span>
      ))}
    </>
  );
}
