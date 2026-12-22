import type { Note } from "../core/schema";

// Shapes shared by the Assistant's study agent and its UI.
export type ChatTurn = { role: "user" | "assistant"; text: string };

export type ChatNote = Pick<
  Note,
  "id" | "title" | "body" | "sourceUrl" | "course" | "updatedAt"
>;

/** What the student is looking at: the lecture pages behind the open Study tab. */
export type ChatFocus = {
  /** Shown to the student, e.g. "物理学 · 01. ガイダンス". */
  label: string;
  /**
   * Library pages of the open chapter, in course order, or of the whole
   * course on its own page. Empty while the chapter is not collected.
   */
  noteIds: string[];
};

// Common words that would make every English passage "match".
const STOP = new Set(
  "the and for are but not you all any can had her was one our out has his how its may new now see two way who did get let put say she too use what when where which while with this that from have they will your about there their would could should into than then them these those been were also some more most such only over very just like does".split(
    " ",
  ),
);
/**
 * Search terms: two-character runs of Japanese (no spaces to split on), and
 * whole katakana or Latin words without common ones. Hiragana alone is mostly
 * grammar (について, ですか), so it counts only when there is nothing else.
 */
export function grams(s: string) {
  const t = s.normalize("NFKC").toLowerCase();
  const out = new Set<string>();
  const kana = new Set<string>();
  for (const run of t.match(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu,
  ) ?? []) {
    for (const [word] of run.matchAll(/[\p{Script=Katakana}ー]{2,}/gu))
      out.add(word.length > 3 ? word.replace(/ー$/, "") : word);
    if (run.length === 1) out.add(run);
    for (let i = 0; i < run.length - 1; i++) {
      const pair = run.slice(i, i + 2);
      if (/^\p{Script=Hiragana}+$/u.test(pair)) kana.add(pair);
      // Half of a katakana word matches unrelated ones (コンピ|ュータ, デ|ータ).
      else if (!/[\p{Script=Katakana}ー]/u.test(pair)) out.add(pair);
    }
  }
  for (const w of t.match(/[\p{L}\p{N}]{3,}/gu) ?? [])
    if (
      !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(w) &&
      !STOP.has(w)
    )
      out.add(w);
  // Two capitals are a name or an abbreviation (HM, AI), not a stray word.
  for (const [w] of s
    .normalize("NFKC")
    .matchAll(/(?<![A-Za-z0-9])[A-Z]{2}(?![A-Za-z0-9])/g))
    out.add(w.toLowerCase());
  // A letter joined to a character is one term (p値, X線).
  for (const [w] of t.matchAll(/(?<![a-z0-9])[a-z]\p{Script=Han}/gu))
    out.add(w);
  return out.size ? out : kana;
}
