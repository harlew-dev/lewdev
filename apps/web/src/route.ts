/** Hash routes, so the server only ever serves one page. */
import type { Params } from "./types";

export type Route =
  | { kind: "sandboxes" }
  | { kind: "home"; pluginId: string; viewId: string }
  | { kind: "sandbox"; sandboxId: string; tab: string }
  | { kind: "terminal"; sandboxId: string; sessionId?: string; newShell?: boolean }
  | { kind: "page"; pluginId: string; viewId: string; params: Params; title: string };

function enc(value: string): string {
  return encodeURIComponent(value);
}

export function href(route: Route): string {
  switch (route.kind) {
    case "sandboxes":
      return "#/";
    case "home":
      return `#/home/${enc(route.pluginId)}/${enc(route.viewId)}`;
    case "sandbox":
      return `#/sandbox/${enc(route.sandboxId)}/${enc(route.tab)}`;
    case "terminal": {
      const query = new URLSearchParams();
      if (route.sessionId) query.set("session", route.sessionId);
      if (route.newShell) query.set("new", "1");
      const q = query.toString();
      return `#/terminal/${enc(route.sandboxId)}${q ? `?${q}` : ""}`;
    }
    case "page": {
      const query = new URLSearchParams({ p: JSON.stringify(route.params), t: route.title });
      return `#/page/${enc(route.pluginId)}/${enc(route.viewId)}?${query}`;
    }
  }
}

export function parse(hash: string): Route {
  const raw = hash.replace(/^#/, "") || "/";
  const [path = "/", queryString = ""] = raw.split("?");
  const query = new URLSearchParams(queryString);
  const parts = path
    .split("/")
    .filter(Boolean)
    .map((part) => decodeURIComponent(part));
  const [head, a, b] = parts;
  if (head === "home" && a && b) return { kind: "home", pluginId: a, viewId: b };
  if (head === "sandbox" && a) return { kind: "sandbox", sandboxId: a, tab: b ?? "overview" };
  if (head === "terminal" && a) {
    const sessionId = query.get("session") ?? undefined;
    return {
      kind: "terminal",
      sandboxId: a,
      ...(sessionId ? { sessionId } : {}),
      ...(query.get("new") === "1" ? { newShell: true } : {}),
    };
  }
  if (head === "page" && a && b) {
    let params: Params = {};
    try {
      const parsed = JSON.parse(query.get("p") ?? "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) params = parsed as Params;
    } catch {
      // Bad link: open with no params.
    }
    return { kind: "page", pluginId: a, viewId: b, params, title: query.get("t") ?? b };
  }
  return { kind: "sandboxes" };
}

export function go(route: Route): void {
  window.location.hash = href(route);
}
