// What one found passage shows: a short stretch of readable text around the
// match, with the words that matched. Pure text, so it is tested without a page.
import { grams } from "../ai/chat";
import type { Hit } from "../search";

export type Piece = { text: string; mark: boolean };

const clean = (s: string) =>
  s
    .replace(/^\[\d{2,3}:\d\d[–-]\d{2,3}:\d\d\]\s*/gm, "")
    .replace(/^## Page \d+\s*$/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();

/** Where the query, or failing that its words, stand in `text`. */
function matches(text: string, query: string): [number, number][] {
  const low = text.toLowerCase();
  // Lowercasing can change the length of rare letters; marks would then slip.
  if (low.length !== text.length) return [];
  const find = (words: Iterable<string>) => {
    const found: [number, number][] = [];
    for (const word of words)
      for (let i = low.indexOf(word); i >= 0; i = low.indexOf(word, i + 1))
        found.push([i, i + word.length]);
    found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const joined: [number, number][] = [];
    for (const [from, to] of found) {
      const last = joined.at(-1);
      if (last && from <= last[1]) last[1] = Math.max(last[1], to);
      else joined.push([from, to]);
    }
    return joined;
  };
  const whole = query.trim().toLowerCase();
  const exact = whole ? find([whole]) : [];
  if (exact.length) return exact;
  // Pairs of letters reach into the grammar after a word (録音|の).
  return find(grams(query)).map(([a, b]) => {
    const word = text.slice(a, b).replace(/\p{Script=Hiragana}+$/u, "");
    return [a, word ? a + word.length : b];
  });
}

const LENGTH = 140;
const LEAD = 40;

export function excerpt(hit: Pick<Hit, "text">, query: string): Piece[] {
  const text = clean(hit.text);
  const marks = matches(text, query);
  const first = marks[0]?.[0] ?? 0;
  let from = first > LEAD ? first - LEAD : 0;
  // Start at a sentence or a word when one begins just before the match.
  const lead = text.slice(from, first);
  const start = /[。．！？!?]\s*|\.\s+|\s/.exec(lead);
  if (from && start) from += start.index + start[0].length;
  const to = Math.min(text.length, from + LENGTH);
  const pieces: Piece[] = [];
  const add = (s: string, mark: boolean) => {
    if (s) pieces.push({ text: s, mark });
  };
  let at = from;
  for (const [a, b] of marks) {
    if (a >= to) break;
    add(text.slice(at, Math.max(a, at)), false);
    add(text.slice(Math.max(a, at), Math.min(b, to)), true);
    at = Math.min(b, to);
  }
  add(text.slice(at, to), false);
  if (from) pieces.unshift({ text: "…", mark: false });
  if (to < text.length) pieces.push({ text: "…", mark: false });
  return pieces;
}

/** Where in its page a passage stands, as the student would say it. */
export function place(hit: Pick<Hit, "startSeconds" | "page">) {
  if (hit.startSeconds !== undefined) {
    const s = hit.startSeconds;
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }
  return hit.page ? `p. ${hit.page}` : "";
}

/**
 * A passage found by its words must share half of them with the query, or
 * stand on a page whose name has the query. One common word of a long
 * question is not a match.
 */
export function sharesWords(hit: Hit, query: string) {
  if (hit.marks.length) return true;
  const flat = (s: string) => s.normalize("NFKC").toLowerCase();
  const whole = flat(query.trim());
  if (flat(`${hit.title} ${hit.course}`).includes(whole)) return true;
  const words = [...grams(query)];
  const text = flat(hit.text);
  return (
    words.length > 0 &&
    words.filter((w) => text.includes(w)).length * 2 >= words.length
  );
}

export type PageHits = { noteId: string; hits: Hit[] };
function byPage(hits: readonly Hit[]): PageHits[] {
  const pages = new Map<string, Hit[]>();
  for (const hit of hits)
    pages.set(hit.noteId, [...(pages.get(hit.noteId) ?? []), hit]);
  return Array.from(pages, ([noteId, hits]) => ({ noteId, hits }));
}

/**
 * The two parts of the result list. Passages with the words come first and
 * keep the order they appeared in; those found by meaning arrive later and
 * go below, so nothing moves under the pointer.
 */
export function arrange(
  first: readonly Hit[],
  latest: readonly Hit[],
  query: string,
) {
  const words = first.filter((h) => sharesWords(h, query));
  const shown = new Set(words.map((h) => h.id));
  const meaning = latest.filter((h) => h.by !== "words" && !shown.has(h.id));
  return { words: byPage(words), meaning: byPage(meaning) };
}
