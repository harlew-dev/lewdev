import type { TerminalSession } from "./client.js";

export const LEWDEV_SESSION_NAME = "lewdev";
/**
 * The session Open terminal reattaches to: the newest running PTY session named
 * "lewdev". Sessions started from "New shell session" get a numbered name, so
 * they are listed but do not hijack Open terminal.
 */
export function findReattachSession(sessions: TerminalSession[]): TerminalSession | undefined {
  return sessions
    .filter(
      (session) =>
        session.name === LEWDEV_SESSION_NAME && session.status === "running" && session.pty,
    )
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
}

/**
 * The next free "lewdev-N" name for a new shell. The base "lewdev" counts as
 * one, so the first extra shell is "lewdev-2".
 */
export function nextShellSessionName(sessions: TerminalSession[]): string {
  let highest = 1;
  for (const session of sessions) {
    const match = /^lewdev(?:-(\d+))?$/.exec(session.name);
    if (!match) {
      continue;
    }
    const number = match[1] === undefined ? 1 : Number(match[1]);
    if (Number.isInteger(number) && number > highest) {
      highest = number;
    }
  }
  return `${LEWDEV_SESSION_NAME}-${highest + 1}`;
}
