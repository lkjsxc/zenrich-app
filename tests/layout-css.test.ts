import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const css = readFileSync("src/ui/styles.css", "utf8");
/** Split into top-level blocks so rules can be attributed to their @media. */
function blocks() {
  const out: { query: string; body: string }[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const head = css
      .slice(i, open)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .trim();
    let depth = 1,
      j = open + 1;
    while (depth && j < css.length) {
      if (css[j] === "{") depth++;
      if (css[j] === "}") depth--;
      j++;
    }
    out.push({
      query: head.startsWith("@media") ? head : "",
      body: css.slice(open + 1, j - 1),
    });
    i = j;
  }
  return out;
}
const hides = (selector: string) =>
  blocks()
    .filter((b) =>
      new RegExp(
        `${selector.replace(".", "\\.")}\\s*\\{[^}]*display:\\s*none`,
      ).test(b.body),
    )
    .map((b) => b.query);
it("never leaves a width with no search field", () => {
  // The top bar search and the Library's own filter swap at one breakpoint.
  expect(hides(".global-search")).toEqual(["@media (max-width: 800px)"]);
  expect(hides(".library-search")).toEqual(["@media (min-width: 801px)"]);
});
it("keeps colour out of component rules", () => {
  const rules = blocks()
    .filter((b) => !b.query.startsWith("@media (prefers"))
    .map((b) => b.body)
    .join("\n");
  const outsideTokens = rules
    .split("\n")
    .filter(
      (line) =>
        /#[0-9a-fA-F]{3,8}\b/.test(line) &&
        !/^\s*--[\w-]+:/.test(line) &&
        !/box-shadow|background: #fff;/.test(line),
    );
  expect(outsideTokens).toEqual([]);
});

/** The tokens of one theme, by the selector that sets them. */
function tokens(selector: string) {
  const at = css.indexOf(selector + " {");
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]),
  );
}
function contrast(a: string, b: string) {
  const light = (hex: string) =>
    [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [x, y] = [light(a), light(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
const dark = ':root[data-theme="dark"]';
it.each([
  ["light", ":root"],
  ["dark", dark],
])("keeps text and controls readable in the %s theme", (_, selector) => {
  const t = tokens(selector);
  const low: string[] = [];
  const check = (ink: string, on: string[], least: number) =>
    on.forEach((paper) => {
      const ratio = contrast(t[ink], t[paper]);
      if (ratio < least) low.push(`${ink} on ${paper}: ${ratio.toFixed(2)}`);
    });
  const papers = ["bg", "surface", "soft", "chrome", "chrome-hover", "accent"];
  check("ink", [...papers, "selection"], 4.5);
  check("muted", papers, 4.5);
  check("action", ["bg", "surface", "chrome", "accent"], 4.5);
  check("danger", ["bg", "surface", "soft"], 4.5);
  check("on-action", ["action"], 4.5);
  check("on-danger", ["danger"], 4.5);
  // The edge of a text field or a box to tick (WCAG 1.4.11).
  check("control-line", ["bg", "surface"], 3);
  expect(low).toEqual([]);
});
it("follows the system into the same dark theme as the saved one", () => {
  expect(tokens(":root:not([data-theme])")).toEqual(tokens(dark));
});
