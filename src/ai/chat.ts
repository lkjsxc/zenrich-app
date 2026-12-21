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
  /** Library pages of that chapter (first) and course, in course order. */
  noteIds: string[];
};

// Common words that would make every English passage "match".
const STOP = new Set(
  "the and for are but not you all any can had her was one our out has his how its may new now see two way who did get let put say she too use what when where which while with this that from have they will your about there their would could should into than then them these those been were also some more most such only over very just like does".split(
    " ",
  ),
);
/**
 * Search terms: two-character runs of Japanese (no spaces to split on) and
 * whole Latin words without common ones.
 */
export function grams(s: string) {
  const t = s.normalize("NFKC").toLowerCase();
  const out = new Set<string>();
  for (const run of t.match(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu,
  ) ?? []) {
    if (run.length === 1) out.add(run);
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  for (const w of t.match(/[\p{L}\p{N}]{3,}/gu) ?? [])
    if (
      !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(w) &&
      !STOP.has(w)
    )
      out.add(w);
  return out;
}
