import { randomBytes, timingSafeEqual } from "node:crypto";

/** A URL-safe random secret. */
export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLoopback(hostname: string): boolean {
  return LOOPBACK.has(hostname);
}

/**
 * The Host values this server answers to. Anything else is refused, so a
 * page on another site can't reach it through DNS rebinding.
 */
export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/**
 * Serve sessions: the login token from the printed URL is exchanged for a
 * random session id in an HttpOnly, SameSite=Strict cookie. Sessions last
 * as long as this `lewdev serve` runs.
 */
export class Sessions {
  readonly cookieName: string;
  readonly #token: string;
  readonly #ids = new Set<string>();

  constructor(port: number, token: string) {
    // Cookies aren't port-scoped; the port in the name keeps two serves apart.
    this.cookieName = `lewdev_session_${port}`;
    this.#token = token;
  }

  get token(): string {
    return this.#token;
  }

  /** Exchanges a login token for a session id, or null when it's wrong. */
  login(token: string): string | null {
    if (!safeEqual(token, this.#token)) return null;
    const id = randomSecret();
    this.#ids.add(id);
    return id;
  }

  valid(request: Request): boolean {
    const id = readCookie(request.headers.get("cookie"), this.cookieName);
    if (!id) return false;
    for (const known of this.#ids) {
      if (safeEqual(known, id)) return true;
    }
    return false;
  }

  cookie(id: string): string {
    return `${this.cookieName}=${id}; HttpOnly; SameSite=Strict; Path=/`;
  }
}
