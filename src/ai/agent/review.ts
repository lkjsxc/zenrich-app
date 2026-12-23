import { grams } from "../chat";
import {
  citationPattern,
  parseCitations,
  splitCitations,
  type Evidence,
  type Material,
} from "../citations";

/** One sentence of an answer with the citations that follow it. */
export type Claim = { start: number; end: number; body: string; marks: string };
type Range = { material: Material; from: number; to: number };

const TIMES = /^\[\d{2,3}:\d{2}[–-]\d{2,3}:\d{2}\] /;
const said = ({ material, from, to }: Range) =>
  material.lines
    .slice(from - 1, to)
    .map((line) => line.replace(TIMES, ""))
    .filter((line) => line.trim())
    .join("\n");

/** Sentences that carry citations; the marks may stand before or after 。 */
export function claims(text: string): Claim[] {
  const found: Claim[] = [];
  const marks = String.raw`(?:\s*\[[^\[\]\n]{2,120}\])+`;
  const pattern = new RegExp(marks + String.raw`\s*[。．.!?！？]?`, "g");
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    if (!match[0].match(citationPattern())) continue;
    const before = text.slice(from, match.index);
    // The sentence starts after the last line break or full stop before it.
    const body = before.replace(/[。．.!?！？]\s*$/, "");
    const cut = Math.max(
      body.lastIndexOf("\n"),
      ...[...body.matchAll(/[。！？]|[.!?](?=\s)/g)].map((m) => m.index),
    );
    const start = from + cut + 1;
    const end = match.index + match[0].length;
    found.push({
      start,
      end,
      body: text.slice(start, match.index).trim(),
      marks: match[0].trim(),
    });
    from = end;
  }
  return found;
}

const digits = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/(\d),(?=\d{3})/g, "$1")
    .match(/\d+(?:\.\d+)?/g) ?? [];
/** Share of the claim's wording, and of its numbers, that the lines contain. */
export function support(claim: string, lines: string) {
  const terms = [...grams(claim)];
  const text = lines.normalize("NFKC").toLowerCase();
  const share = terms.length
    ? terms.filter((t) => text.includes(t)).length / terms.length
    : 0;
  const numbers = digits(claim);
  const known = new Set(digits(lines));
  return numbers.length
    ? share *
        (0.5 +
          0.5 * (numbers.filter((n) => known.has(n)).length / numbers.length))
    : share;
}

export function ranges(marks: string, materials: readonly Material[]) {
  return parseCitations(marks, materials).flatMap((c) => {
    const material = materials.find((m) => m.note.id === c.noteId);
    return c.verified && material
      ? [{ material, from: c.startLine, to: c.endLine }]
      : [];
  });
}
const mark = ({ material, from, to }: Range) =>
  `[${material.ref} L${from}${to > from ? `-L${to}` : ""}]`;

/** The one to three lines read this turn whose wording is closest to a claim. */
export function closest(
  claim: string,
  materials: readonly Material[],
  evidence: readonly Evidence[],
) {
  let best: { range: Range; score: number } | undefined;
  for (const material of materials) {
    const read = evidence.filter((e) => e.noteId === material.note.id);
    if (!read.length) continue;
    const lines = material.lines.flatMap((line, i) =>
      line.trim() && read.some((r) => r.startLine <= i + 1 && i < r.endLine)
        ? [i + 1]
        : [],
    );
    for (let i = 0; i < lines.length; i++)
      for (let n = 0; n < 3 && i + n < lines.length; n++) {
        const range = { material, from: lines[i], to: lines[i + n] };
        // A longer passage must earn its place.
        const score = support(claim, said(range)) - 0.06 * n;
        if (!best || score > best.score) best = { range, score };
      }
  }
  return best;
}

/**
 * Point a citation at the lines that say the sentence, when the cited ones
 * plainly do not and other lines read this turn plainly do. The wording stays:
 * asked to correct its own sentences, the bundled model replaced right answers
 * with unrelated lines and took minutes (measured).
 */
export function realign(
  text: string,
  materials: readonly Material[],
  evidence: readonly Evidence[],
) {
  let out = "",
    at = 0;
  const source = splitCitations(text);
  for (const claim of claims(source)) {
    const cited = ranges(claim.marks, materials);
    const now = support(claim.body, cited.map(said).join("\n"));
    const best = closest(claim.body, materials, evidence);
    if (!best || best.score < 0.35 || best.score < now + 0.2) continue;
    // Wording alone cannot judge a citation that partly fits: a course name in
    // the sentence once drew a right one to the page's first line (measured).
    // So lines may be added around it, but only an unrelated one is replaced.
    const { material, from, to } = best.range;
    const widens =
      cited.length > 0 &&
      cited.every(
        (c) => c.material === material && from <= c.from && c.to <= to,
      );
    if (!widens && now >= 0.1) continue;
    const end = source.indexOf(claim.marks, claim.start);
    out +=
      source.slice(at, end) +
      mark(best.range) +
      (claim.marks.match(/[。．.!?！？]$/)?.[0] ?? "");
    at = end + claim.marks.length;
  }
  return out + source.slice(at);
}

/** Leaves out citations of lines that nobody read, and the space before them. */
export function withoutUnread(
  text: string,
  materials: readonly Material[],
  evidence: readonly Evidence[],
) {
  return splitCitations(text).replace(
    new RegExp(String.raw`\s*(?:${citationPattern().source})`, "gi"),
    (mark) =>
      parseCitations(mark, materials, evidence).some((c) => c.verified)
        ? mark
        : "",
  );
}

/** Citations in brackets, or a page's short ref on its own. */
const REF =
  /\[[^\[\]\n]*\]|\s*[（(]\s*(S\d+)\s*[）)]|(?<![\p{Script=Latin}\d])(S\d+)(?![\p{Script=Latin}\d])(の(?=[「『]))?/gu;

export function namesRef(text: string, materials: readonly Material[]) {
  return [...text.matchAll(REF)].some(([, inside, bare]) =>
    materials.some((m) => m.ref === (inside ?? bare)),
  );
}

/** Short refs mean nothing to the student: the page's title takes their place. */
export function withoutRefs(text: string, materials: readonly Material[]) {
  return text.replace(
    REF,
    (raw, inside?: string, bare?: string, title?: string) => {
      const page = materials.find((m) => m.ref === (inside ?? bare));
      if (!page) return raw;
      return inside || title ? "" : `「${page.note.title}」`;
    },
  );
}

/** The local model sometimes leaves the brackets off: S5 L13, S5 L11. */
export const bracketed = (text: string) =>
  text.replace(
    /\[[^\[\]\n]*\]|(?<![\p{Script=Latin}\d])S\d+ L\d+(?:[-–]L?\d+)?/gu,
    (raw) => (raw.startsWith("[") ? raw : `[${raw}]`),
  );
