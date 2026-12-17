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
