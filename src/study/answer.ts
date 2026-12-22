import {
  fallbackSolution,
  guessable,
  QuizAnswerError,
  type Quiz,
  type Solution,
} from "../ai/study";
import type { FittedNotes } from "./excerpts";

/**
 * Answer through AI; when that fails for any reason other than Pause/Stop
 * and every unanswered question is single-choice, return a fallback pick so
 * the run continues (owner, 2026-12-21). `seen.notes` is the lecture text
 * the AI path reached, used to inform the pick.
 */
export async function answerOrFallback(
  quiz: Quiz,
  signal: AbortSignal,
  work: (seen: { notes: string }) => Promise<Solution>,
): Promise<Solution> {
  const seen = { notes: "" };
  try {
    return await work(seen);
  } catch (error) {
    if (signal.aborted) throw error;
    const fallback = fallbackSolution(
      quiz,
      error instanceof Error ? error.message : String(error),
      seen.notes,
      // Answers the AI declined to stand behind are not kept.
      error instanceof QuizAnswerError && error.reason !== "stopped"
        ? error.partial
        : [],
    );
    if (!fallback) throw error;
    return fallback;
  }
}

/** Waiting hours for a provider cooldown would stop the run too; a pick is allowed instead. */
export const waitsForCooldown = (quiz: Quiz) =>
  !quiz.questions.every(guessable);

export function noteExcerpts(solution: Solution, fitted: FittedNotes) {
  if (!fitted.excerpted || solution.basis) return solution;
  return {
    ...solution,
    basis: "excerpts" as const,
    explanation:
      `From lecture excerpts (the complete lecture exceeds the budget): ${solution.explanation}`.slice(
        0,
        4000,
      ),
  };
}
