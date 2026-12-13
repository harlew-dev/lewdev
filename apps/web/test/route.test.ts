import { expect, test } from "bun:test";

import { href, parse, type Route } from "../src/route";

test("routes round-trip through the hash", () => {
  const routes: Route[] = [
    { kind: "sandboxes" },
    { kind: "home", pluginId: "tasks", viewId: "board" },
    { kind: "sandbox", sandboxId: "sbx_1", tab: "agents:chat" },
    { kind: "terminal", sandboxId: "sbx_1", sessionId: "ses_2" },
    { kind: "terminal", sandboxId: "sbx_1", newShell: true },
    {
      kind: "page",
      pluginId: "lewdev",
      viewId: "settings",
      params: { id: "agent-auth", n: 2 },
      title: "A & B / c",
    },
  ];
  for (const route of routes) expect(parse(href(route))).toEqual(route);
});

test("bad links fall back safely", () => {
  expect(parse("#/nowhere")).toEqual({ kind: "sandboxes" });
  expect(parse("")).toEqual({ kind: "sandboxes" });
  expect(parse("#/page/x/y?p=not-json")).toMatchObject({ kind: "page", params: {} });
  expect(parse("#/page/x/y?p=[1,2]")).toMatchObject({ params: {} });
});
