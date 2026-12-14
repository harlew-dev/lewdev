/**
 * `lewdev serve`: the web UI on a loopback address. One login token, printed
 * as `http://127.0.0.1:<port>/?token=…`, is swapped for a session cookie and
 * the browser is redirected so the token leaves the address bar. Requests
 * with a foreign Host (DNS rebinding) or a foreign Origin (another site's
 * page) are refused, and every response carries a strict CSP.
 */
import type { Server, ServerWebSocket } from "bun";

import { allowedHosts, isLoopback, randomSecret, Sessions } from "./auth.js";
import { Connection, type RpcContext } from "./rpc.js";

export const DEFAULT_PORT = 7317;
const MAX_MESSAGE_BYTES = 1024 * 1024;

export interface WebAssets {
  js: string;
  css: string;
}

export interface ServeOptions extends Omit<RpcContext, "switchProfile"> {
  assets: WebAssets;
  /**
   * Builds the context for another saved profile. The server then closes
   * every connection and disposes the old plugin host.
   */
  switchProfile?: (name: string) => Promise<Pick<RpcContext, "host" | "api" | "profile">>;
  port?: number;
  hostname?: string;
  /** Fixed login token, for tests. */
  token?: string;
}

export interface RunningServer {
  /** The plugin host in use; another one after a profile switch. */
  readonly host: RpcContext["host"];
  url: string;
  loginUrl: string;
  port: number;
  stop(): Promise<void>;
}

function securityHeaders(port: number): Record<string, string> {
  return {
    "Content-Security-Policy": [
      "default-src 'none'",
      "script-src 'self'",
      // xterm.js writes <style> elements for its theme; scripts stay strict.
      "style-src 'self' 'unsafe-inline'",
      // 'self' covers same-origin WebSockets in current browsers; the explicit
      // sources cover older ones. CSP can't name an IPv6 literal.
      `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}`,
      "img-src 'self' data:",
      "font-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
}

const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>lewdev</title>
<link rel="stylesheet" href="/assets/app.css">
</head>
<body>
<div id="root"></div>
<script type="module" src="/assets/app.js"></script>
</body>
</html>
`;

const SIGNED_OUT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>lewdev</title>
<style>body{font:15px system-ui,sans-serif;background:#0f1115;color:#d7dae0;display:grid;place-items:center;height:100vh;margin:0}main{max-width:32rem;padding:2rem}code{background:#1c1f26;padding:.1rem .3rem;border-radius:4px}</style>
</head><body><main><h1>lewdev</h1><p>Open the link <code>lewdev serve</code> printed in your terminal to sign in. Each run prints a new link.</p></main></body></html>
`;

export async function serve(options: ServeOptions): Promise<RunningServer> {
  const hostname = options.hostname ?? "127.0.0.1";
  if (!isLoopback(hostname)) {
    throw new Error(
      "lewdev serve only listens on this machine for now (127.0.0.1, localhost or ::1).",
    );
  }
  const connections = new Set<Connection>();
  const sockets = new Set<ServerWebSocket<{ connection: Connection | null }>>();
  let switching: Promise<void> | null = null;
  const switchProfile = options.switchProfile;
  let ctx: RpcContext = {
    host: options.host,
    api: options.api,
    version: options.version,
    profile: options.profile,
  };
  if (switchProfile) {
    ctx.switchProfile = (name) => {
      switching ??= (async () => {
        const previous = ctx;
        const next = await switchProfile(name);
        ctx = { ...previous, ...next };
        // Let the caller's reply go out, then drop every connection to the old
        // host; browsers reconnect and say hello to the new one.
        setTimeout(() => {
          for (const ws of sockets) ws.close(1012, "Profile switched");
          // After the sockets' close handlers have let go of it.
          setTimeout(() => void previous.host.dispose(), 500);
        }, 100);
      })().finally(() => {
        switching = null;
      });
      return switching;
    };
  }
  let sessions: Sessions | null = null;
  let hosts = new Set<string>();
  let headers: Record<string, string> = {};

  const respond = (body: string | null, init: ResponseInit & { type?: string } = {}) =>
    new Response(body, {
      status: init.status ?? 200,
      headers: {
        ...headers,
        ...(init.type ? { "Content-Type": init.type } : {}),
        ...((init.headers as Record<string, string>) ?? {}),
      },
    });

  const server: Server<{ connection: Connection | null }> = Bun.serve<{
    connection: Connection | null;
  }>({
    hostname: hostname === "localhost" ? "127.0.0.1" : hostname === "[::1]" ? "::1" : hostname,
    port: options.port ?? DEFAULT_PORT,
    fetch(request, srv) {
      if (!sessions) return respond("Starting.", { status: 503 });
      const url = new URL(request.url);
      if (!hosts.has(request.headers.get("host") ?? "")) {
        return respond("Unknown host.", { status: 421, type: "text/plain" });
      }
      const origin = request.headers.get("origin");
      if (origin !== null && !hosts.has(origin.replace(/^http:\/\//, ""))) {
        return respond("Cross-origin request refused.", { status: 403, type: "text/plain" });
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        return respond("Method not allowed.", { status: 405, type: "text/plain" });
      }

      if (url.pathname === "/" && url.searchParams.has("token")) {
        const id = sessions.login(url.searchParams.get("token") ?? "");
        if (!id) return respond(SIGNED_OUT, { status: 401, type: "text/html; charset=utf-8" });
        return respond(null, {
          status: 303,
          headers: { Location: "/", "Set-Cookie": sessions.cookie(id) },
        });
      }
      const signedIn = sessions.valid(request);
      switch (url.pathname) {
        case "/":
          return signedIn
            ? respond(SHELL, { type: "text/html; charset=utf-8" })
            : respond(SIGNED_OUT, { status: 401, type: "text/html; charset=utf-8" });
        case "/assets/app.js":
          return signedIn
            ? respond(options.assets.js, { type: "text/javascript; charset=utf-8" })
            : respond("Sign in first.", { status: 401 });
        case "/assets/app.css":
          return signedIn
            ? respond(options.assets.css, { type: "text/css; charset=utf-8" })
            : respond("Sign in first.", { status: 401 });
        case "/ws": {
          if (!signedIn) return respond("Sign in first.", { status: 401 });
          if (origin === null) return respond("Origin required.", { status: 403 });
          if (srv.upgrade(request, { data: { connection: null } })) return undefined;
          return respond("Expected a WebSocket.", { status: 400 });
        }
        default:
          return respond("Not found.", { status: 404, type: "text/plain" });
      }
    },
    websocket: {
      maxPayloadLength: MAX_MESSAGE_BYTES,
      idleTimeout: 120,
      sendPings: true,
      open(ws: ServerWebSocket<{ connection: Connection | null }>) {
        sockets.add(ws);
        const connection = new Connection(ctx, (message) => {
          if (ws.readyState === 1) ws.send(JSON.stringify(message));
        });
        ws.data.connection = connection;
        connections.add(connection);
      },
      message(ws, message) {
        const text = typeof message === "string" ? message : new TextDecoder().decode(message);
        void ws.data.connection?.handle(text);
      },
      close(ws) {
        sockets.delete(ws);
        const connection = ws.data.connection;
        if (connection) {
          connection.close();
          connections.delete(connection);
        }
      },
    },
  });

  const port = server.port ?? options.port ?? DEFAULT_PORT;
  sessions = new Sessions(port, options.token ?? randomSecret());
  hosts = allowedHosts(port);
  headers = securityHeaders(port);
  const base = `http://127.0.0.1:${port}`;
  return {
    get host() {
      return ctx.host;
    },
    url: base,
    loginUrl: `${base}/?token=${sessions.token}`,
    port,
    async stop() {
      for (const connection of connections) connection.close();
      connections.clear();
      await server.stop(true);
    },
  };
}
