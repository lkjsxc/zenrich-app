import type { Note, Provider } from "../core/schema";
import { assistantContext } from "./assistant-context";
import { generate } from "./providers";

export type SummarySource = Pick<Note, "id" | "title" | "body"> & {
  sourceUrl?: string;
};
export type SummaryOptions = { language?: string; maxChars?: number };

export function summaryContext(
  provider: Provider,
  notes: readonly SummarySource[],
  { language, maxChars }: SummaryOptions = {},
) {
  const target = language?.trim() || "the language of the source material";
  const limit =
    maxChars === undefined
      ? ""
      : ` in at most ${maxChars} characters including citations`;
  const question = `Summarize the main points in ${target}${limit}. Use only the supplied evidence. Cite the supporting sources with [S1], [S2], etc. Return only the summary.`;
  const context = assistantContext(
    question,
    notes.map((note) => ({ ...note, sourceUrl: note.sourceUrl ?? "" })),
    provider.contextChars,
  );
  if (!notes.length || notes.some((note) => !note.body.trim()))
    return {
      ...context,
      error: "Each selected source needs text to summarize.",
    };
  if (
    maxChars !== undefined &&
    (!Number.isSafeInteger(maxChars) || maxChars < 1)
  )
    return {
      ...context,
      error: "Use a positive whole number for the summary length.",
    };
  return context;
}

export async function summarize(
  provider: Provider,
  notes: readonly SummarySource[],
  signal: AbortSignal,
  options?: SummaryOptions,
) {
  signal.throwIfAborted();
  const { prompt, error } = summaryContext(provider, notes, options);
  if (error) throw new Error(error);
  return generate(provider, prompt, signal);
}
