import type { TerminalSession } from "@lewdev/core";

export {
  findReattachSession,
  LEWDEV_SESSION_NAME,
  nextShellSessionName,
} from "@lewdev/core";

export const SESSION_LOG_LINES = 2000;

/** A session's command as one line; an empty argv is a login shell. */
export function sessionCommand(session: TerminalSession): string {
  return session.argv.length === 0 ? "login shell" : session.argv.join(" ");
}

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
// CSI, OSC and the shorter two-character escapes terminal programs emit.
const ANSI_ESCAPE = new RegExp(
  `${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}\\][^${BEL}]*(?:${BEL}|${ESC}\\\\)|${ESC}[@-_]`,
  "g",
);

function stripControlCharacters(value: string): string {
  let result = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) {
      result += character;
    }
  }
  return result;
}

/**
 * The last `maxLines` readable lines of a raw session log. The log is terminal
 * output, so colours and other escape sequences are stripped, and a carriage
 * return keeps only the final text written to that line.
 */
export function tailSessionLog(bytes: Uint8Array, maxLines: number = SESSION_LOG_LINES): string[] {
  if (bytes.length === 0 || maxLines <= 0) {
    return [];
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const readable = stripControlCharacters(text.replace(ANSI_ESCAPE, ""));
  const lines = readable
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.split("\r").pop() ?? "");
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.slice(-maxLines);
}
