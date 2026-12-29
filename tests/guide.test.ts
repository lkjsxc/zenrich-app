import { expect, test } from "vitest";
import { guide, parseBlocks, type GuideLanguage } from "../src/ui/guide";

const languages = Object.keys(guide) as GuideLanguage[];
const texts = (body: string) =>
  parseBlocks(body).flatMap((b) =>
    "items" in b
      ? b.items
      : "rows" in b
        ? [...b.head, ...b.rows.flat()]
        : [b.text],
  );

test("both languages have the same guide pages in the same order", () => {
  const slugs = guide.en.map((p) => p.slug);
  expect(slugs.length).toBeGreaterThan(5);
  expect(new Set(slugs).size).toBe(slugs.length);
  expect(guide.ja.map((p) => p.slug)).toEqual(slugs);
});

test.each(languages)("every page of the %s guide can be shown whole", (l) => {
  const slugs = guide[l].map((p) => p.slug);
  for (const page of guide[l]) {
    expect(page.title && page.description && page.body, page.slug).toBeTruthy();
    for (const link of page.body.matchAll(/\]\(([^)]*)\)/g))
      expect(slugs, `${page.slug}: ${link[1]}`).toContain(link[1].slice(1));
    for (const text of texts(page.body)) {
      const rest = text
        .replace(/`[^`]+`/g, "")
        .replace(/\*\*[^*]+\*\*/g, "")
        .replace(/\[[^\]]+\]\(#[a-z]+\)/g, "");
      // Marks left over would be shown to the reader as they are.
      expect(rest, page.slug).not.toMatch(/\*\*|`|\]\(|^\s*[-#|]|https?:/);
    }
  }
});

test.each(languages)("tables of the %s guide have even rows", (l) => {
  for (const page of guide[l])
    for (const b of parseBlocks(page.body))
      if (b.kind === "table")
        for (const row of b.rows) expect(row).toHaveLength(b.head.length);
});
