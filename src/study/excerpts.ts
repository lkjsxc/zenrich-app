import { guessable, type Quiz } from "../ai/study";

export type FittedNotes = { notes: string; excerpted: boolean };

const plain = (s: string) =>
  s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
const grams = (s: string) => {
  const t = plain(s);
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
};

/** Lecture text cut into passages of about `size` characters, each keeping its source label. */
function passages(notes: string, size = 700) {
  const out: string[] = [];
  for (const source of notes.split(/\n\n---\n\n/)) {
    const header = source.match(/^\[S\d+\][^\n]*/)?.[0] ?? "";
    const body = header ? source.slice(header.length) : source;
    let current = "";
    for (const line of body.split(/\n/)) {
      if (current && current.length + line.length > size) {
        out.push(`${header}\n${current.trim()}`);
        current = "";
      }
      // A line longer than a passage (an unbroken transcript) is split as well.
      for (let i = 0; i < line.length; i += size) {
        const part = line.slice(i, i + size);
        if (current.length + part.length > size && current) {
          out.push(`${header}\n${current.trim()}`);
          current = "";
        }
        current += part + (i + size >= line.length ? "\n" : "");
      }
    }
    if (current.trim()) out.push(`${header}\n${current.trim()}`);
  }
  return out;
}

/**
 * The lecture text for a quiz request. The complete text is sent when it fits
 * every connection. When it does not and every question is single-choice,
 * the passages most related to the question are sent instead, so the run
 * continues with an informed answer rather than a blind fallback pick
 * (owner, 2026-12-21: 4択 should not stop the run). Other question types
 * still pause: a written answer from partial text is not checked well enough.
 */
export function fitQuizNotes(
  quiz: Quiz,
  notes: string,
  budgets: number[],
): FittedNotes {
  const budget = Math.min(4_000_000, ...budgets);
  const size = JSON.stringify({ quiz, notes }).length;
  if (size <= budget) return { notes, excerpted: false };
  if (!quiz.questions.every(guessable))
    throw new Error(
      `The complete question and lecture materials need ${size.toLocaleString()} source characters; a Study connection allows ${budget.toLocaleString()}. Choose an online connection with a larger source budget, or answer this quiz on the page and resume. No text was omitted or sent.`,
    );
  const lead =
    "Excerpts of the lecture most related to this question (the complete lecture exceeds this connection's budget):\n\n";
  const room = budget - JSON.stringify({ quiz, notes: lead }).length - 200;
  const question = grams(
    [
      quiz.statement,
      ...quiz.questions.flatMap((q) => [q.text, ...q.options]),
    ].join(" "),
  );
  const list = passages(notes);
  const ranked = list
    .map((text, index) => {
      const g = grams(text);
      let hits = 0;
      for (const x of question) if (g.has(x)) hits++;
      return { index, text, score: hits };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen: typeof ranked = [];
  let used = 0;
  for (const p of ranked) {
    const cost = JSON.stringify(p.text).length - 2 + 8;
    if (used + cost > room) continue;
    chosen.push(p);
    used += cost;
  }
  if (!chosen.length)
    throw new Error(
      `The question alone exceeds this connection's ${budget.toLocaleString()}-character budget.`,
    );
  chosen.sort((a, b) => a.index - b.index);
  return {
    notes: lead + chosen.map((p) => p.text).join("\n\n…\n\n"),
    excerpted: true,
  };
}
