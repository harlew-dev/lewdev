// Source: ui.harlew.com
// Component: status
// Version: 0.12.0

import {
  Children,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { cx } from "@/lib/lewui/cx";
import { Icon } from "@/components/ui/icon";
import { TextShimmer } from "@/components/ui/text-shimmer";
import { AnimatedHeight } from "@/components/ui/animated-height";
import { formatDuration } from "@/components/ui/format-duration";
import { StatusLabel } from "@/components/ui/lewui/status-label";
import { StatusMark, isLiveStatus, progressShare } from "@/components/ui/lewui/status-mark";
import { StatusPlace, type HeadClaim } from "@/components/ui/lewui/status-place";
import { isRowClick } from "@/components/ui/lewui/row-click";
import { statusTree, treeBranch } from "@/components/ui/lewui/tree-branch";
import { useElapsed } from "@/components/ui/lewui/use-elapsed";

/**
 * Where something with a live state is: not started, under way, waiting on
 * someone, or settled as done, failed or stopped.
 */
export type StatusState =
  | "pending"
  | "active"
  | "waiting"
  | "done"
  | "failed"
  | "stopped";

/**
 * How far it has got: a percentage from 0 to 100, a count such as 3 of 6,
 * or null for work with no measure.
 */
export type StatusProgress = number | { value: number; max: number } | null;

/** The words for each state, for apps that translate them. */
export type StatusLabels = Partial<Record<StatusState, string>>;

const defaultLabels: Record<StatusState, string> = {
  pending: "Queued",
  active: "In progress",
  waiting: "Waiting",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
};

// Starting work is announced once it has held this long, so work that
// settles at once says only that. Waiting and the settled states are
// announced straight away.
const ANNOUNCE_AFTER_MS = 1000;

// A live clock appears after a second, so a quick step never flickers.
const CLOCK_AFTER_MS = 1000;

const lineColours: Partial<Record<StatusState, string>> = {
  failed: "text-danger-600 dark:text-danger-400",
  done: "text-muted-foreground",
  stopped: "text-muted-foreground",
  pending: "text-muted-foreground",
};

// Icon buttons and links in the actions slot shrink to the 20px line, so a
// row with actions keeps the tree lines' geometry. Their hit area stays 44px
// on touch screens.
const actionClasses = cx(
  "flex shrink-0 items-center gap-0.5",
  "[&_[data-slot=button]]:size-5 [&_[data-slot=button]]:px-0 [&_[data-slot=button]]:text-muted-foreground",
  "[&_[data-slot=button][data-hover]]:text-foreground [&_[data-slot=button][data-popup-open]]:text-foreground",
  "[&_[data-slot=button]_[data-slot=icon]]:size-3.5",
);

function progressWords(progress: StatusProgress | undefined): string | undefined {
  if (progress === null || progress === undefined) return undefined;
  if (typeof progress === "number") {
    const share = progressShare(progress);
    return share === undefined ? undefined : `${Math.round(share * 100)}%`;
  }
  return `${progress.value} of ${progress.max}`;
}

/**
 * Announces a change of state in a polite region, never the activity text
 * or the clock. Nothing is said on mount.
 */
function useStateAnnouncement(state: StatusState, words: string, enabled: boolean) {
  const [message, setMessage] = useState("");
  const previous = useRef<StatusState | null>(null);
  const latest = useRef(words);
  latest.current = words;

  useEffect(() => {
    if (!enabled) return;
    const before = previous.current;
    previous.current = state;
    if (before === null || before === state) return;
    if (state !== "active") {
      setMessage(latest.current);
      return;
    }
    const timer = window.setTimeout(
      () => setMessage(latest.current),
      ANNOUNCE_AFTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [state, enabled]);

  return message;
}

export type StatusProps = {
  /** Where it is. */
  state: StatusState;
  /** Its name, shown before the activity: a service, a file, a job. */
  label?: ReactNode;
  /** A 12px mark inside the ring. */
  icon?: ReactNode;
  /** What it is doing now, such as “Building the image”. Defaults to the state's word. */
  activity?: string;
  /** When it started, in epoch ms. Without it the clock starts on the first active render. */
  startedAt?: number;
  /** How long it ran, once settled (history). */
  durationMs?: number;
  /** A percentage (0–100) or `{ value, max }`; the ring fills to it. */
  progress?: StatusProgress;
  /** Small icon buttons or links for the line, after the clock. */
  actions?: ReactNode;
  /**
   * `pill`: a bordered chip. `plain`: the same line with no frame, for rows
   * and headers. Defaults to `pill`, and to `plain` inside a `StatusGroup`,
   * a `Timeline` row or a stacked line.
   */
  variant?: "pill" | "plain";
  /**
   * `inline`: the name and the activity on one line. `stacked`: the name
   * above the activity, for a taller row. Defaults to `inline`, and to
   * `stacked` in a `Timeline` row.
   */
  layout?: "inline" | "stacked";
  /**
   * Announce state changes in a polite live region. Defaults to on, and
   * inside a `StatusGroup` to off but for the outermost group's head line;
   * off in a `Timeline` row.
   */
  announce?: boolean;
  labels?: StatusLabels;
  className?: string;
};

/**
 * A compact live line for anything with a state that changes while you
 * watch: a deploy, a job, an upload, an import. A ring that turns while it
 * works (or fills to its progress), its name, what it is doing now, and how
 * long it has run. The activity crossfades as it changes and shimmers while
 * it works; waiting pings once; done, failed and stopped settle the ring and
 * freeze the clock. A polite region announces work starting (once it holds
 * for a second), waiting and the settled states; never the activity or the
 * clock.
 */
export function Status({
  state,
  label,
  icon,
  activity,
  startedAt,
  durationMs,
  progress,
  actions,
  variant,
  layout,
  announce,
  labels,
  className,
}: StatusProps) {
  const place = useContext(StatusPlace);
  const head = place.head;
  const inGroup = place.depth > 0 || head !== undefined;
  layout ??= place.row ? "stacked" : "inline";
  const stacked = layout === "stacked";
  variant ??= inGroup || place.row || stacked ? "plain" : "pill";
  announce ??= head ? head.announce : !(inGroup || place.row);

  const words = { ...defaultLabels, ...labels };
  const live = isLiveStatus(state);
  const stateWord = words[state];
  const line = activity ?? stateWord;
  const elapsed = useElapsed({ running: live, startedAt, durationMs });
  const showClock =
    state !== "pending" &&
    elapsed !== undefined &&
    (!live || elapsed >= CLOCK_AFTER_MS);

  const labelled = label !== undefined && label !== null && label !== false && label !== "";
  const labelText =
    typeof label === "string" || typeof label === "number" ? String(label) : undefined;
  const spoken = `${labelText ? `${labelText}: ` : ""}${
      activity && (state === "active" || state === "waiting" || state === "failed")
        ? activity
        : stateWord
    }`;
  const message = useStateAnnouncement(state, spoken, announce);
  const progressText = progressWords(progress);

  // A Timeline row's label tells the row its state, for the timeline's
  // announcements.
  const reportState = place.row?.reportState;
  useLayoutEffect(() => {
    reportState?.(state);
  }, [reportState, state]);

  // A group's head line takes the group's toggle, after the clock and
  // before the actions, and names it with the label.
  const claim = head?.claim;
  useLayoutEffect(() => {
    if (!claim) return;
    claim(labelled ? "labelled" : "unlabelled");
    return () => claim(null);
  }, [claim, labelled]);

  const mark = (
    <StatusMark
      state={state}
      icon={icon}
      progress={progress}
      className={stacked ? "size-4.5" : undefined}
    />
  );
  const name = labelled && (
    <span
      data-slot="status-name"
      id={head ? head.labelId : undefined}
      className={cx("min-w-0 truncate font-medium text-foreground", stacked && "block")}
    >
      {label}
    </span>
  );
  // The state in words for a screen reader when the line shows an activity.
  const spokenState = (line !== stateWord || progressText) && (
    <span className="sr-only">
      {stacked && labelled ? ", " : ""}
      {line !== stateWord ? `${stateWord}: ` : ""}
      {progressText ? `${progressText}, ` : ""}
    </span>
  );
  const activityLine = (
    <span
      data-slot="status-activity"
      className={cx("min-w-0 overflow-hidden", stacked && "block text-caption")}
    >
      <StatusLabel labelKey={line} className={stacked ? "max-w-full" : undefined}>
        <TextShimmer
          active={live}
          className={cx(
            "block truncate",
            stacked
              ? state === "failed"
                ? lineColours.failed
                : "text-muted-foreground"
              : (lineColours[state] ?? "text-foreground"),
          )}
        >
          {line}
        </TextShimmer>
      </StatusLabel>
    </span>
  );
  const clock = showClock && (
    <span
      data-slot="status-time"
      className={cx(
        "flex shrink-0 items-center gap-1.5 text-muted-foreground tabular-nums",
        stacked && "text-caption",
      )}
    >
      {!stacked && <span aria-hidden="true">·</span>}
      {formatDuration(elapsed)}
    </span>
  );

  return (
    <div
      data-slot="status"
      data-state={state}
      data-variant={variant}
      data-layout={layout}
      className={cx(
        "max-w-full min-w-0 items-center gap-2 text-sm/5",
        (actions && variant === "plain") || stacked ? "flex w-full" : "inline-flex",
        variant === "pill" &&
          cx(
            "rounded-control border border-border bg-background ps-control-1.5",
            stacked ? "py-1" : "h-8",
            actions ? "pe-control-1.5" : "pe-control-3",
          ),
        className,
      )}
    >
      <StatusPlace.Provider value={{ depth: place.depth }}>
        {mark}
        {stacked ? (
          <span data-slot="status-text" className="min-w-0 flex-1">
            {name}
            {spokenState}
            {activityLine}
          </span>
        ) : (
          <>
            {name}
            {spokenState}
            {activityLine}
          </>
        )}
        {clock}
        {head?.toggle && <span className="-ms-1 flex shrink-0">{head.toggle}</span>}
        {actions && (
          <span
            data-slot="status-actions"
            className={cx(actionClasses, variant === "plain" && !stacked && "ms-auto")}
          >
            {actions}
          </span>
        )}
        {announce && (
          <span role="status" aria-live="polite" className="sr-only">
            {message}
          </span>
        )}
      </StatusPlace.Provider>
    </div>
  );
}

const defaultCountLabel = (count: number) =>
  count === 1 ? "1 item" : `${count} items`;

export type StatusGroupProps = {
  /** The group's own line: a `Status`, plain text, or a row of your own. */
  label: ReactNode;
  /** Its items: `Status` lines, other nodes, or groups of their own. */
  children?: ReactNode;
  /** Whether the items show, when you control it. */
  open?: boolean;
  /** Whether the items show at first. @default true */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * How many items the toggle folds, for a screen reader, after the head
   * line's name. @default "1 item", "3 items"
   */
  getCountLabel?: (count: number) => string;
  className?: string;
};

// The tree lines, all from the parent's ring (10px in, 10px down on a
// 20px plain row) to each child's; the first starts a little under the
// parent's ring.
const branch = cx(treeBranch, "flex flex-col ps-7 pt-2");

/**
 * A tree of live lines: the group's own line, then each item under it,
 * joined to it by tree lines. An item with items of its own is another
 * group, to any depth. The chevron after the head line, or a click anywhere
 * on the row, folds the items away. Status lines inside are plain, and only
 * the outermost head line announces.
 */
export function StatusGroup({
  label,
  children,
  open: openProp,
  defaultOpen = true,
  onOpenChange,
  getCountLabel = defaultCountLabel,
  className,
}: StatusGroupProps) {
  const { depth } = useContext(StatusPlace);
  const listId = useId();
  const headId = useId();
  const labelId = useId();
  const countId = useId();
  const [openState, setOpenState] = useState(defaultOpen);
  const [claimed, setClaimed] = useState<HeadClaim>(null);
  const open = openProp ?? openState;
  const items = Children.toArray(children);
  const hasItems = items.length > 0;

  const toggle = () => {
    setOpenState(!open);
    onOpenChange?.(!open);
  };

  const onRowClick = (event: MouseEvent<HTMLDivElement>) => {
    if (isRowClick(event)) toggle();
  };

  const toggleButton = hasItems ? (
    <button
      type="button"
      data-slot="status-group-toggle"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      aria-labelledby={`${claimed === "labelled" ? labelId : headId} ${countId}`}
      onClick={toggle}
      className={cx(
        "grid size-5 shrink-0 place-items-center rounded-control text-muted-foreground",
        "transition-[background-color,color] duration-(--ui-duration-press) ease-out",
        "hover:bg-accent hover:text-foreground focus-visible:focus-ring",
      )}
    >
      <Icon
        name="chevron-right"
        aria-hidden="true"
        className={cx(
          "size-3.5 shrink-0 rtl:-scale-x-100",
          "transition-[rotate] duration-(--ui-duration-menu) ease-out",
          open && "rotate-90 rtl:-rotate-90",
        )}
      />
      <span id={countId} className="sr-only">
        {getCountLabel(items.length)}
      </span>
    </button>
  ) : null;

  const headPlace: StatusPlace = {
    depth,
    head: {
      announce: depth === 0,
      labelId,
      claim: setClaimed,
      toggle: claimed ? toggleButton : null,
    },
  };
  const itemPlace = useMemo<StatusPlace>(() => ({ depth: depth + 1 }), [depth]);

  return (
    <div
      data-slot="status-group"
      data-open={open ? "" : undefined}
      className={cx("min-w-0 text-sm/5", className)}
    >
      <div
        data-slot="status-group-head"
        onClick={hasItems ? onRowClick : undefined}
        className={cx("relative isolate flex min-w-0 items-center gap-1", hasItems && "group/head")}
      >
        {hasItems && (
          <span
            aria-hidden="true"
            className={cx(
              "pointer-events-none absolute -inset-x-1.5 -inset-y-1 -z-1 rounded-control bg-accent opacity-0",
              "transition-opacity duration-(--ui-duration-press) ease-out group-hover/head:opacity-100",
            )}
          />
        )}
        <div id={headId} className={cx("flex min-w-0", claimed && "flex-1")}>
          <StatusPlace.Provider value={headPlace}>{label}</StatusPlace.Provider>
        </div>
        {!claimed && toggleButton}
      </div>
      <AnimatedHeight open={open && hasItems} id={listId}>
        <StatusPlace.Provider value={itemPlace}>
          <ul role="list" data-slot="status-group-items" className={statusTree}>
            {items.map((child, index) => (
              <li
                key={isValidElement(child) && child.key !== null ? child.key : index}
                className={branch}
              >
                {child}
              </li>
            ))}
          </ul>
        </StatusPlace.Provider>
      </AnimatedHeight>
    </div>
  );
}
