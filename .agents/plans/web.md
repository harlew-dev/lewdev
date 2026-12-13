# The web UI: `lewdev serve`

> Status: Draft · Phase 3 · Updated: 2026-12-13

`lewdev serve` runs the host and serves a React app that renders the same views as the TUI, plugins
included (D1, D2). It's local-only for now; the auth layer has a seam for users later.

## Starting it

```sh
lewdev serve                 # 127.0.0.1:7317, prints the URL
lewdev serve --open          # and opens the browser
lewdev serve --port 0        # any free port
lewdev serve --host 0.0.0.0  # refused without --i-understand-this-is-exposed (later: users)
```

It prints:

```
lewdev is serving profile "default" at
  http://127.0.0.1:7317/?token=G3k…(43 chars)
Anyone with this link can use your lewdev. Press Ctrl+C to stop.
```

The TUI's command palette gets "Open in web UI", which starts `serve` in the background if it isn't
running and opens the browser with a fresh link.

## Auth (D13)

- **The token:** 32 random bytes, base64url, generated at start, held in memory only, valid for this
  `serve` process. It's never written to disk or logged; the printed URL is the only copy.
- **Exchange:** `GET /?token=…` with a valid token creates a session (32 more random bytes), sets
  `lewdev_session=<id>; HttpOnly; SameSite=Strict; Path=/` (plus `Secure` when served over HTTPS),
  and answers `303` to `/`, which takes the token out of the address bar and history. Compared in
  constant time. A bad token gets a plain 401 page that says to use the link `serve` printed.
- **Every request** needs the cookie. Sessions last as long as the process; `serve` restarting signs
  everyone out, which is the point of a per-run token.
- **DNS rebinding:** the `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`, or the
  request is refused before anything else.
- **CSRF and cross-site WebSockets:** state-changing requests and the WebSocket upgrade require an
  `Origin` equal to the served origin.
- **Headers:** a strict CSP (`default-src 'self'`; xterm.js needs no exceptions), `X-Frame-Options:
  DENY`, `Referrer-Policy: no-referrer`.

### Later: users

The host already takes a `Principal` on every call (today always `{ kind: "local" }`). Multi-user
`serve` adds a login method (one-time codes like agent-auth's admin, or OIDC), principals per user,
and per-user profiles and secrets. Plugins see `ctx.principal`; nothing else in the plugin API changes.

## Transport

One WebSocket, `/ws`, carrying JSON-RPC 2.0, plus binary frames for terminals:

| Method                                                | Direction | Does                                                     |
| ----------------------------------------------------- | --------- | -------------------------------------------------------- |
| `view.open`                                           | →         | `{ contribution, params }` → `viewId` and the first tree |
| `view.tree`                                           | ←         | A new tree for an open view                              |
| `view.action`                                         | →         | `{ viewId, actionId, args }` → result or error           |
| `view.close`                                          | →         |                                                          |
| `stream.subscribe` / `stream.data`                    | → / ←     | Logs, transcripts                                        |
| `terminal.attach` / binary frames / `terminal.resize` | ↔         | PTY sessions, the same as the TUI's embedded terminal    |
| `toast`, `navigate`, `confirm`                        | ←         | What `ctx.toast` and friends ask for                     |
| `host.info`                                           | →         | Version, profile, installed plugins, update status       |

The TUI calls the same host functions in-process, so the two frontends can't drift: if it works in one,
the host already supports it in the other.

## Assets and build

- `apps/web`: React, Vite, TypeScript strict, Biome, versions pinned exactly. It imports the view
  types from `@lewdev/plugin-api` and nothing from `apps/tui`.
- `bun run build` builds `apps/web` first and embeds `apps/web/dist` in the binary through Bun's file
  embedding; `serve` serves it from memory. `bun run dev` serves Vite with a proxy to a dev host.
- Size budget: the SPA under 1 MB gzipped, xterm.js included.

## Testing

- Host-level: auth (token exchange, wrong token, missing cookie, bad `Host`, bad `Origin`), the
  JSON-RPC methods against fixture plugins.
- Web renderer: one test per primitive, with the same fixture trees the TUI renderer is tested with.
