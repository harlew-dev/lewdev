// Source: ui.harlew.com
// Component: use-elapsed
// Version: 0.12.0

import { useEffect, useRef, useState } from "react";

/**
 * Milliseconds something has been running: live while `running` (from
 * `startedAt`, or from the first running render when there is none), ticking
 * every 100ms under ten seconds and every second after, the precision
 * `formatDuration` shows. Once it stops, `durationMs` when given, or else the
 * last value it reached. Undefined when nothing is known.
 */
export function useElapsed({
  running,
  startedAt,
  durationMs,
}: {
  running: boolean;
  startedAt?: number;
  durationMs?: number;
}): number | undefined {
  const ownStart = useRef<number | null>(null);
  const last = useRef<number | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());

  // A clock of its own starts on the first running render and resets once
  // it stops, so later work counts from its own start.
  if (running) ownStart.current ??= Date.now();
  else ownStart.current = null;
  const start = startedAt ?? ownStart.current ?? undefined;
  const live = running && start !== undefined ? Math.max(0, now - start) : undefined;
  const slow = (live ?? 0) >= 10_000;

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), slow ? 1000 : 100);
    return () => window.clearInterval(timer);
  }, [running, slow]);

  if (running) {
    last.current = live;
    return live;
  }
  return durationMs ?? last.current;
}
