import { expect, test } from "bun:test";

import { unwrapColorMixSupports } from "../build";

test("color-mix overrides nested in a rule become plain declarations", () => {
  const css = `.dark {
  --a: red;
  @supports (color: color-mix(in lab, red, red)) {
    & {
      --a: color-mix(in oklab, var(--x) 10%, transparent);
    }
  }
  --b: blue;
  @supports (color: color-mix(in lab, red, red)) {
    & {
      --b: color-mix(in oklab, var(--y) 20%, transparent);
    }
  }
}`;
  const out = unwrapColorMixSupports(css);
  expect(out).not.toContain("@supports");
  expect(out).not.toContain("& {");
  expect(out.indexOf("--a: red")).toBeLessThan(out.indexOf("--a: color-mix"));
  expect(out).toContain("--b: color-mix(in oklab, var(--y) 20%, transparent);");
});

test("top-level color-mix overrides keep their rules", () => {
  const css = `.x { color: red; }
@supports (color: color-mix(in lab, red, red)) {
  .x { color: color-mix(in oklab, var(--x) 50%, transparent); }
}
@supports (display: grid) { .y { display: grid; } }`;
  const out = unwrapColorMixSupports(css);
  expect(out).toContain(".x { color: color-mix(in oklab, var(--x) 50%, transparent); }");
  expect(out).toContain("@supports (display: grid) { .y { display: grid; } }");
});
