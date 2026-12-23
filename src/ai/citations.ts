import type { ChatNote } from "./chat";

export type LineRange = { startLine: number; endLine: number };
export type Passage = LineRange & { text: string };
export type Material = { ref: string; note: ChatNote; lines: string[] };
export type Evidence = LineRange & { noteId: string; offset?: number };
export type Citation = Omit<Evidence, "offset"> &
  Pick<ChatNote, "title" | "course" | "sourceUrl"> & {
    ref: string;
    excerpt: string;
    verified: boolean;
  };

/** How much of a long line a search hit shows the assistant, from its offset. */
export const HIT_CHARS = 240;

export function linesOf(body: string) {
  return body.split(/\r?\n/);
}

/** Never renumber wrapped lines or skip empty lines when assigning coordinates. */
export function indexedPassages(body: string, size = 900): Passage[] {
  if (!Number.isSafeInteger(size) || size < 1) throw new RangeError("size");
  const result: Passage[] = [];
  let current: Passage | undefined;
  for (const [index, line] of linesOf(body).entries()) {
    const number = index + 1;
    if (current && current.text.length + 1 + line.length <= size) {
      current.text += "\n" + line;
      current.endLine = number;
      continue;
    }
    for (let offset = 0; offset < Math.max(1, line.length); offset += size) {
      current = {
        startLine: number,
        endLine: number,
        text: line.slice(offset, offset + size),
      };
      result.push(current);
    }
  }
  return result;
}

export function numbered({ text, startLine }: Passage) {
  return linesOf(text)
    .map((line, i) => `L${startLine + i}: ${line}`)
    .join("\n");
}

/**
 * [S1 L12-L18], [S2: 4], [note-id L3–L5] or a bare [S1]. Without an L, only an
 * S ref may stand before the colon: nums[1:3] and [12:30] are not citations.
 */
export const citationPattern = () =>
  /\[([^\s\[\]]{1,120}?)(?:\s*:\s*L|(?<=\[S\d+)\s*:\s*|\s+L)(\d+)(?:\s*[-–—]\s*L?(\d+))?\]|\[(S\d+)\]/gi;

const single =
  /^([^\s\[\]]{1,120}?)(?:\s*:\s*L|(?<=^S\d+)\s*:\s*|\s+L)(\d+)(?:\s*[-–—]\s*L?(\d+))?$/i;
const sameSource = /^L(\d+)(?:\s*[-–—]\s*L?(\d+))?$/i;

/**
 * Models often list several ranges in one bracket: [S2 L2, L9] or
 * [S1 L5; S2 L3-L4]. Rewrite each such list as adjacent single markers
 * ([S2 L2][S2 L9]) so every range is parsed, checked and clickable. Brackets
 * that are not entirely citations are left alone.
 */
export function splitCitations(text: string) {
  return text.replace(/\[([^\[\]\n]{1,400})\]/g, (raw, inside: string) => {
    // The local model sometimes writes a range as L1:L3.
    const body = inside.replace(/\b(L\d+)\s*:\s*(L\d+)\b/gi, "$1-$2");
    const whole = body === inside ? raw : `[${body}]`;
    const parts = body.trim().split(/\s*[,;、，；]\s*/);
    if (parts.length < 2) return whole;
    const out: string[] = [];
    let ref = "";
    for (const part of parts) {
      const full = single.exec(part);
      const short = full ? null : sameSource.exec(part);
      const bare = /^S\d+$/i.test(part);
      if (full) ref = full[1];
      else if (bare) {
        ref = part;
        out.push(`[${part}]`);
        continue;
      } else if (!short || !ref) return whole;
      const [first, last] = full ? [full[2], full[3]] : [short![1], short![2]];
      out.push(`[${ref} L${first}${last ? `-L${last}` : ""}]`);
    }
    return out.join("");
  });
}

/** The key parseCitations deduplicates on, in the order citations appear. */
export function citationKey(
  id: string | undefined,
  first: string | undefined,
  last: string | undefined,
  bare: string | undefined,
) {
  const start = Number(first ?? 1);
  return JSON.stringify([id ?? bare, start, Number(last ?? start), !!first]);
}

/** Structural verification only. An optional evidence set also requires line coverage. */
export function parseCitations(
  text: string,
  materials: readonly Material[],
  evidence?: readonly Evidence[],
): Citation[] {
  const refs = new Map(materials.map((m) => [m.ref, m]));
  const ids = new Map(materials.map((m) => [m.note.id, m]));
  const citations: Citation[] = [];
  const seen = new Set<string>();
  for (const [, id, first, last, bare] of splitCitations(text).matchAll(
    citationPattern(),
  )) {
    const ref = id ?? bare;
    const source = refs.get(ref.toUpperCase()) ?? ids.get(ref);
    const note = source?.note;
    const start = Number(first ?? 1),
      end = Number(last ?? start);
    const key = citationKey(id, first, last, bare);
    if (seen.has(key)) continue;
    seen.add(key);
    const count = source?.lines.length ?? 0;
    let startLine = Math.min(count, Math.max(1, start));
    let endLine = Math.min(count, Math.max(startLine, end));
    let verified =
      !!first &&
      !!source &&
      startLine === start &&
      endLine === end &&
      start <= end;
    // Blank lines carry no claim. [S1 L1-L2] on a one-line transcript that
    // ends with a newline cites L1, and a blank line between two read lines
    // need not have been read itself.
    const blank = (n: number) => !source!.lines[n - 1].trim();
    if (verified) {
      let a = startLine,
        b = endLine;
      while (a < b && blank(a)) a++;
      while (b > a && blank(b)) b--;
      const read = evidence?.filter((r) => r.noteId === note?.id);
      for (let n = a; verified && read && n <= b; n++)
        verified =
          (n > a && blank(n)) ||
          read.some((r) => r.startLine <= n && n <= r.endLine);
      if (verified) [startLine, endLine] = [a, b];
    }
    // A hit in a single-line transcript may be far beyond the first screenful.
    const offset =
      startLine === endLine
        ? (evidence?.find(
            (r) =>
              r.noteId === note?.id && r.startLine === startLine && r.offset,
          )?.offset ?? 0)
        : 0;
    citations.push({
      ref,
      noteId: note?.id ?? "",
      title: note?.title ?? "",
      course: note?.course ?? "",
      sourceUrl: note?.sourceUrl ?? "",
      startLine,
      endLine,
      verified,
      excerpt:
        verified && source
          ? source.lines
              .slice(startLine - 1, Math.min(endLine, startLine + 99))
              .join("\n")
              // At a hit, the excerpt is the part the assistant was shown.
              .slice(offset, offset + (offset ? HIT_CHARS : 2000))
          : "",
    });
    if (citations.length >= 100) break;
  }
  return citations;
}
