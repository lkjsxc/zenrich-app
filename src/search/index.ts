import { db } from "../core/db";
import { grams } from "../ai/chat";
import type { Note } from "../core/schema";
import { passages, related } from "./semantic";
import { semanticEnabled } from "./preference";
export {
  indexStatus,
  useIndexStatus,
  pause,
  resume,
  rebuild,
  type IndexStatus,
} from "./semantic";

export type Hit = {
  id: string;
  noteId: string;
  title: string;
  course: string;
  kind: Note["kind"];
  /** Half-open UTF-16 offsets in note.body. Marks are relative to text. */
  start: number;
  end: number;
  startSeconds?: number;
  page?: number;
  text: string;
  marks: [number, number][];
  by: "words" | "meaning" | "both";
  score: number;
};
export type SearchOptions = {
  course?: string;
  kinds?: readonly Note["kind"][];
  /** Passages found by meaning. Passages with the words are never cut. */
  limit?: number;
  signal?: AbortSignal;
};
const normalize = (s: string) => s.normalize("NFKC").toLowerCase();
type Part = { note: Note; start: number; end: number; text: string };
/** The lecture time or the page number that holds `at` in a note's body. */
export function placeAt(
  { kind, body }: Pick<Note, "kind" | "body">,
  at: number,
): Pick<Hit, "startSeconds" | "page"> {
  if (kind === "transcript") {
    const line = at ? body.lastIndexOf("\n", at - 1) + 1 : 0;
    const time = /^\[(\d{2,3}):(\d{2})[–-]/.exec(body.slice(line, line + 12));
    return time ? { startSeconds: Number(time[1]) * 60 + Number(time[2]) } : {};
  }
  if (kind === "document") {
    // A passage may begin just before the heading of its page.
    const head = body.lastIndexOf("\n## Page ", at + 3) + 1;
    const page = /^## Page (\d+)/.exec(body.slice(head, head + 20));
    return page ? { page: Number(page[1]) } : {};
  }
  return {};
}
const idOf = ({ note, start }: Part) => JSON.stringify([note.id, start]);
function hit(p: Part, query: string, score: number, by: Hit["by"]): Hit {
  const { note, start, end, text } = p;
  const marks: Hit["marks"] = [];
  const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of text.matchAll(new RegExp(pattern, "giu")))
    marks.push([m.index!, m.index! + m[0].length]);
  return {
    id: idOf(p),
    noteId: note.id,
    title: note.title,
    course: note.course,
    kind: note.kind,
    start,
    end,
    text,
    score,
    by,
    marks,
    ...placeAt(note, start + (marks[0]?.[0] ?? 0)),
  };
}

/** The first batch needs no model. Subsequent batches replace it. */
export async function* search(
  q: string,
  {
    course,
    kinds,
    limit = 30,
    signal = new AbortController().signal,
  }: SearchOptions = {},
): AsyncGenerator<Hit[]> {
  signal.throwIfAborted();
  const query = q.trim().slice(0, 640);
  if (!query || limit <= 0) {
    yield [];
    return;
  }
  const notes = await db.notes
    .filter(
      (n) =>
        !n.archivedAt &&
        (!course || course === n.course) &&
        (!kinds?.length || kinds.includes(n.kind)),
    )
    .toArray();
  const needle = normalize(query);
  const terms = Array.from(grams(query)).slice(0, 64);
  const seen = terms.map(() => 0);
  let count = 0;
  const found: {
    p: Part;
    exact: boolean;
    title: boolean;
    matches: number[];
  }[] = [];
  for (const note of notes) {
    const title = normalize(note.title + " " + note.course).includes(needle);
    for (const part of note.body.trim()
      ? passages(note.body)
      : [{ start: 0, end: 0, text: "" }]) {
      if (++count % 512 === 0) {
        await new Promise((r) => setTimeout(r, 0));
        signal.throwIfAborted();
      }
      const text = normalize(part.text);
      const exact = text.includes(needle);
      const matches = terms.flatMap((term, i) => {
        if (!text.includes(term)) return [];
        seen[i]++;
        return [i];
      });
      if (exact || matches.length || (title && !part.start))
        found.push({ p: { note, ...part }, exact, title, matches });
    }
  }
  const weight = seen.map((n) => Math.log(1 + (count + 1) / (n + 1)));
  const total = weight.reduce((a, b) => a + b, 0) || 1;
  const words = found
    .map(({ p, exact, title, matches }) => ({
      p,
      score:
        (exact ? 2 : 0) +
        (title ? 1 : 0) +
        matches.reduce((s, i) => s + weight[i], 0) / total,
    }))
    .sort((a, b) => b.score - a.score);
  signal.throwIfAborted();
  yield words.map(({ p, score }) => hit(p, query, score, "words"));
  if (!semanticEnabled()) return;
  const similar = await related(notes, query, signal, limit);
  if (!similar.length) return;
  // Reciprocal rank fusion avoids treating cosine and term weights as comparable.
  const ranked = new Map<string, Hit>();
  words.forEach(({ p }, i) =>
    ranked.set(idOf(p), hit(p, query, 1 / (20 + i), "words")),
  );
  const byId = new Map(notes.map((n) => [n.id, n]));
  similar.forEach(({ noteId, start, end }, i) => {
    const note = byId.get(noteId)!;
    const p = { note, start, end, text: note.body.slice(start, end) };
    const old = ranked.get(idOf(p));
    ranked.set(
      idOf(p),
      hit(p, query, (old?.score ?? 0) + 1 / (20 + i), old ? "both" : "meaning"),
    );
  });
  signal.throwIfAborted();
  yield Array.from(ranked.values()).sort((a, b) => b.score - a.score);
}
