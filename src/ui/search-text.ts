// What one found passage shows: a short stretch of readable text around the
// match, with the words that matched. Pure text, so it is tested without a page.
import { grams } from "../ai/chat";
import type { Hit } from "../search";

export type Piece = { text: string; mark: boolean };

type Readable = { text: string; at: number[] };

/** The text without cue times and headings' signs, and where each letter was. */
function readable(raw: string): Readable {
  let text = "";
  const at: number[] = [];
  const add = (s: string, from: number) => {
    for (let i = 0; i < s.length; i++) at.push(from + i);
    text += s;
  };
  let from = 0;
  let title = false;
  for (const line of raw.split("\n")) {
    const start = from;
    from += line.length + 1;
    if (/^## Page \d+\s*$/.test(line)) {
      title = true;
      continue;
    }
    const sign = /^(?:\[\d{2,3}:\d\d[–-]\d{2,3}:\d\d\]|#{1,6}(?=\s))\s*/.exec(
      line,
    );
    const words = [...line.slice(sign?.[0].length ?? 0).matchAll(/\S+/g)];
    if (!words.length) continue;
    const base = start + (sign?.[0].length ?? 0);
    for (const [i, m] of words.entries()) {
      if (i || text) add(" ", base + m.index);
      add(m[0], base + m.index);
    }
    // A slide's or a section's title does not run into its first sentence.
    const heading = sign?.[0].startsWith("#") || (title && line.length <= 60);
    title = false;
    if (heading && from < raw.length && !/[。．.！？!?:：]\s*$/.test(line))
      add(" —", from - 1);
  }
  return { text, at };
}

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

const LEAD = 40;
const NEAR = 100;

/** The marks to show: the place where most of the searched words meet. */
function gather(marks: [number, number][], exact: boolean) {
  let best = 0;
  let most = 0;
  if (!exact)
    marks.forEach(([from], i) => {
      let sum = 0;
      for (let j = i; j < marks.length && marks[j][1] <= from + NEAR; j++)
        sum += marks[j][1] - marks[j][0];
      if (sum > most) [best, most] = [i, sum];
    });
  return marks.slice(best);
}

/**
 * What a passage shows, and the stretch of the raw text it stands for. The
 * time beside it, the jump and the shading all use that one stretch.
 */
export function excerpt(hit: Pick<Hit, "text">, query: string) {
  const { text, at: raw } = readable(hit.text);
  const all = matches(text, query);
  const exact =
    all.length > 0 &&
    text.slice(...all[0]).toLowerCase() === query.trim().toLowerCase();
  const marks = gather(all, exact);
  const first = marks[0]?.[0] ?? 0;
  let from = first > LEAD ? first - LEAD : 0;
  // Start at a sentence or a word when one begins just before the match.
  const lead = text.slice(from, first);
  const start = /[。．！？!?]\s*|\.\s+|\s/.exec(lead);
  if (from && start) from += start.index + start[0].length;
  // Latin letters are half as wide, and a word is not cut in two.
  const wide = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(
    text.slice(from, from + 140),
  );
  let to = Math.min(text.length, from + (wide ? 140 : 280));
  if (!wide && to < text.length) {
    const space = text.lastIndexOf(" ", to);
    if (space > first + 40) to = space;
  }
  const pieces: Piece[] = [];
  const add = (s: string, mark: boolean) => {
    if (s) pieces.push({ text: s, mark });
  };
  let at = from;
  for (const [a, b] of all) {
    if (b <= from) continue;
    if (a >= to) break;
    add(text.slice(at, Math.max(a, at)), false);
    add(text.slice(Math.max(a, at), Math.min(b, to)), true);
    at = Math.min(b, to);
  }
  add(text.slice(at, to), false);
  if (from) pieces.unshift({ text: "…", mark: false });
  if (to < text.length) pieces.push({ text: "…", mark: false });
  // Without marks (found by meaning) the whole passage is the place.
  const near = marks.filter(([, b]) => exact || b <= first + NEAR);
  const last = (exact ? near[0]?.[1] : near.at(-1)?.[1]) ?? text.length;
  const spot = raw.length
    ? { start: raw[first], end: raw[Math.max(first, last - 1)] + 1 }
    : undefined;
  return { pieces, spot };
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
export function sharesWords(
  hit: Hit,
  query: string,
  words: readonly string[] = [...grams(query)],
) {
  if (hit.marks.length) return true;
  const flat = (s: string) => s.normalize("NFKC").toLowerCase();
  const whole = flat(query.trim());
  if (flat(`${hit.title} ${hit.course}`).includes(whole)) return true;
  const text = flat(hit.text);
  return (
    words.length > 0 &&
    words.filter((w) => text.includes(w)).length * 2 >= words.length
  );
}

export type PageHits = { noteId: string; hits: Hit[] };
function byPage(hits: readonly Hit[]): PageHits[] {
  const pages = new Map<string, Hit[]>();
  for (const hit of hits) {
    const page = pages.get(hit.noteId);
    if (page) page.push(hit);
    else pages.set(hit.noteId, [hit]);
  }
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
  const terms = [...grams(query)];
  const words = first.filter((h) => sharesWords(h, query, terms));
  const shown = new Set(words.map((h) => h.id));
  const meaning = latest.filter((h) => h.by !== "words" && !shown.has(h.id));
  return { words: byPage(words), meaning: byPage(meaning) };
}
