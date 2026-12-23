import {
  parseCitations,
  splitCitations,
  type Evidence,
  type Material,
} from "../citations";
import {
  claims,
  digits,
  ranges,
  said as text,
  support,
  type Claim,
} from "./review";

/** One short request to the model, outside the conversation. */
export type Ask = (
  system: string,
  prompt: string,
  tokens: number,
) => Promise<string>;

/** Alone, each of these two objects to many right sentences, but rarely to the same ones (measured). */
const LENIENT = `You check a student's study notes against the lecture. Most sentences are right. Different wording, a shorter version, or a detail left out is OK. Reply WRONG only if a reader would learn something false or something the lecture lines do not say. Reply with one word, OK or WRONG.`;
const STRICT = `Compare a sentence with its source lines, fact by fact: who, what, when, where, which term means what, and why. Paraphrase and translation are fine. Reply with one word: WRONG if any fact in the sentence differs from the source or is missing from it, OK otherwise.`;
const CORRECT = `You correct one sentence of a study answer. Change only the part that the lecture lines do not say, so that the sentence says exactly what the lines say. Keep the rest of the wording, the language and the style of the sentence. Reply with the corrected sentence only, without brackets or comments.`;

const cited = (claim: Claim, materials: readonly Material[]) =>
  ranges(claim.marks, materials).map(text).join("\n");
/** The cited lines with one line of the lecture on each side. */
function around(claim: Claim, materials: readonly Material[]) {
  return ranges(claim.marks, materials)
    .map((range) => {
      const has = (n: number) => !!range.material.lines[n - 1]?.trim();
      let { from, to } = range;
      do from--;
      while (from > 1 && !has(from));
      do to++;
      while (to < range.material.lines.length && !has(to));
      return text({ ...range, from: Math.max(1, from), to });
    })
    .join("\n");
}

/**
 * Has the model compare each cited sentence with its lines and correct only
 * the ones that fail. A correction must pass the comparison too and may not
 * bring in a number the lines do not have. Otherwise the sentence stays. One
 * that only repeats what the answer already said is left out.
 */
export async function check(
  answer: string,
  question: string,
  materials: readonly Material[],
  evidence: readonly Evidence[],
  ask: Ask,
) {
  const source = splitCitations(answer);
  let out = "",
    at = 0;
  for (const claim of claims(source)) {
    const body = claim.body.replace(/^(?:[-*•・]\s+|\d+[.)]\s+|[、,\s])+/, "");
    if (
      !/[\p{L}\p{N}]{2}/u.test(body) ||
      !parseCitations(claim.marks, materials, evidence).some((c) => c.verified)
    )
      continue;
    // Copied from the lines: nothing to compare.
    if (support(body, cited(claim, materials)) >= 0.97) continue;
    const lines = around(claim, materials);
    const { title } = ranges(claim.marks, materials)[0].material.note;
    const about = (sentence: string) =>
      `Lecture: ${title}\nLines:\n${lines}\n\nQuestion: ${question}\n\n${sentence}`;
    const wrong = async (judge: string, sentence: string) =>
      /^\W*WRONG/i.test(await ask(judge, about(`Sentence:\n${sentence}`), 8));
    if (!(await wrong(LENIENT, body)) || !(await wrong(STRICT, body))) continue;
    const fixed = (
      await ask(CORRECT, about(`Draft sentence:\n${body}`), 300)
    ).trim();
    const known = new Set(digits(lines));
    if (
      !fixed ||
      fixed === body ||
      /[\n\[\]]/.test(fixed) ||
      fixed.length > body.length * 2 + 20 ||
      digits(fixed).some((n) => !known.has(n)) ||
      (await wrong(LENIENT, fixed))
    )
      continue;
    const start = source.indexOf(claim.body, claim.start);
    const said = source.slice(0, claim.start).replace(/\[S\d[^\]\n]*\]/g, "");
    if (support(fixed, said) >= 0.9) {
      out += source.slice(at, claim.start).trimEnd();
      at = claim.end;
      continue;
    }
    out +=
      source.slice(at, start) +
      claim.body.slice(0, claim.body.length - body.length) +
      fixed.replace(/[。．.]$/, "") +
      (body.match(/[。．.!?！？]$/)?.[0] ?? "");
    at = start + claim.body.length;
  }
  return out + source.slice(at);
}
