// Source: ui.harlew.com
// Component: status-mark
// Version: 0.12.0

// The live mark a Status draws: a ring around an
// optional icon. It shares its settled glyphs with ProgressSteps' marker.
import type { ReactNode } from "react";
import { cx } from "@/lib/lewui/cx";
import { Cross, DrawnCheck, Square, Swap } from "@/components/ui/lewui/step-marker";
import type { StatusProgress, StatusState } from "@/components/ui/status";

/** Whether the thing is under way: the ring is live and the clock runs. */
export function isLiveStatus(state: StatusState): boolean {
  return state === "active" || state === "waiting";
}

/** A progress value as a share from 0 to 1, or undefined when it has none. */
export function progressShare(progress: StatusProgress | undefined): number | undefined {
  if (progress === null || progress === undefined) return undefined;
  const share =
    typeof progress === "number"
      ? progress / 100
      : progress.max > 0
        ? progress.value / progress.max
        : 0;
  return Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : undefined;
}

const ringColours: Record<StatusState, string> = {
  pending: "text-muted-foreground",
  // The working arc is the text colour: the theme's primary can be near the
  // background in dark styles. Waiting on someone takes the info hue.
  active: "text-foreground",
  waiting: "text-info-600 dark:text-info-400",
  done: "text-success-600 dark:text-success-400",
  failed: "text-danger-600 dark:text-danger-400",
  stopped: "text-muted-foreground",
};

// The ring: r 8.5 on a 20-unit box, 1.5 wide, so a 12px icon fits inside.
const R = 8.5;

/**
 * A ring around an icon. Pending is a dashed hollow ring; active, an arc
 * turns (or fills to `progress`); waiting is a solid info-coloured ring
 * with a dot that pings once; done, failed and stopped close the ring in
 * their colour, and without an icon the middle shows a drawn check, a cross
 * or a square. Under reduced motion the arc and ping hold still and the
 * check appears whole.
 */
export function StatusMark({
  state,
  icon,
  progress,
  className,
}: {
  state: StatusState;
  icon?: ReactNode;
  progress?: StatusProgress;
  className?: string;
}) {
  const live = isLiveStatus(state);
  const share = progressShare(progress);
  const spinning = state === "active" && share === undefined;

  let middle: ReactNode = null;
  let middleKey = "none";
  if (icon) {
    middle = <span className="grid size-full place-items-center *:size-3">{icon}</span>;
    middleKey = "icon";
  } else if (state === "done") {
    middle = <DrawnCheck />;
    middleKey = "done";
  } else if (state === "failed") {
    middle = <Cross />;
    middleKey = "failed";
  } else if (state === "stopped") {
    middle = <Square />;
    middleKey = "stopped";
  } else if (state === "waiting") {
    middle = (
      // A dot is a circle by meaning. theme-lint-ignore-next-line
      <span className="m-auto block size-1.5! rounded-full bg-current" />
    );
    middleKey = "waiting";
  }

  return (
    <span
      data-slot="status-mark"
      data-state={state}
      aria-hidden="true"
      className={cx(
        "relative inline-block size-5 shrink-0",
        ringColours[state],
        className,
      )}
    >
      {state === "waiting" && (
        <span
          key="ping"
          // A ping is a circle by meaning. theme-lint-ignore-next-line
          className="absolute inset-0 animate-ping rounded-full bg-current/25 [animation-iteration-count:1]"
        />
      )}
      <svg
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        className={cx("absolute inset-0 size-full", spinning && "animate-spin")}
      >
        {state === "pending" ? (
          <circle cx="10" cy="10" r={R} strokeDasharray="2.5 2.5" opacity={0.7} />
        ) : live ? (
          <>
            <circle cx="10" cy="10" r={R} opacity={0.2} />
            {state === "waiting" ? (
              <circle cx="10" cy="10" r={R} />
            ) : share === undefined ? (
              <path d={`M10 ${10 - R}a${R} ${R} 0 0 1 ${R} ${R}`} strokeLinecap="round" />
            ) : (
              <circle
                data-slot="status-mark-progress"
                cx="10"
                cy="10"
                r={R}
                pathLength={100}
                strokeDasharray={`${Math.max(share * 100, 0.01)} 100`}
                strokeLinecap="round"
                transform="rotate(-90 10 10)"
                className="transition-[stroke-dasharray] duration-500 ease-out"
              />
            )}
          </>
        ) : (
          <circle cx="10" cy="10" r={R} opacity={state === "stopped" ? 0.5 : 0.9} />
        )}
      </svg>
      <span className="absolute inset-1">
        <Swap id={middleKey}>{middle}</Swap>
      </span>
    </span>
  );
}
