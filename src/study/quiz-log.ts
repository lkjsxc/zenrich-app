import { z } from "zod";
import { quizSchema, solutionSchema } from "../ai/study";
import { MAX_QUIZ_RETRIES, type RunRecord } from "./model";

/**
 * A confirmation test Zenrich answered: its questions, every answer it sent
 * and Study's result for each. A run itself keeps only the test it is at.
 */
export const quizLogSchema = z.object({
  /** The test's page, `/courses/1/chapters/2/exercise/3`. */
  id: z.string().min(1).max(1000),
  courseId: z.string().regex(/^\d+$/),
  course: z.string().max(500),
  chapter: z.string().max(500),
  quiz: quizSchema,
  tries: z
    .array(
      z.object({
        answer: solutionSchema,
        at: z.number().finite(),
        /** Missing: Study's result was not seen. */
        passed: z.boolean().optional(),
      }),
    )
    .max(100),
  updatedAt: z.number().finite(),
});
export type QuizLog = z.infer<typeof quizLogSchema>;

const wrongCount = (r: RunRecord, url: string) => {
  const c = r.checkpoint;
  return (
    (c.wrong?.url === url ? c.wrong.answers.length : 0) +
    (c.notices.some((n) => n.url === url && n.failed) ? 1 : 0)
  );
};

/**
 * What saving `next` over `old` says about the test at hand: an answer was
 * sent, or Study's result for the last one came in. Undefined: nothing new.
 */
export function logQuiz(
  old: RunRecord,
  next: RunRecord,
  saved?: QuizLog,
): QuizLog | undefined {
  const c = next.checkpoint;
  const url = c.materialUrl || old.checkpoint.materialUrl;
  // The answer is cleared in the same save that reports it as wrong.
  const same = old.checkpoint.materialUrl === url;
  const quiz = c.quiz ?? (same ? old.checkpoint.quiz : null);
  const answer = c.answer ?? (same ? old.checkpoint.answer : null);
  const place = url.match(/^\/courses\/(\d+)\/chapters\/\d+(?=\/)/);
  if (!quiz || !answer || !place) return;
  const waiting = old.checkpoint.phase === "submitting" && same;
  const sent = c.phase === "submitting" && c.sent;
  const passed = c.phase === "passed" && waiting;
  const wrong = wrongCount(next, url) > wrongCount(old, url) && waiting;
  if (!sent && !passed && !wrong) return;
  const tries = [...(saved?.tries ?? [])];
  const last = tries.at(-1);
  const open =
    !!last &&
    last.passed === undefined &&
    JSON.stringify(last.answer) === JSON.stringify(answer);
  if (sent) {
    if (open) return;
    tries.push({ answer, at: Date.now() });
  } else {
    if (open) tries.pop();
    tries.push({ answer, at: open ? last.at : Date.now(), passed });
  }
  return {
    id: url,
    courseId: place[1],
    course: next.plan.courseTitle ?? saved?.course ?? "",
    chapter:
      next.plan.chapters.find((x) => x.path === place[0])?.title ??
      saved?.chapter ??
      "",
    quiz,
    tries: tries.slice(-(MAX_QUIZ_RETRIES + 1) * 4),
    updatedAt: Date.now(),
  };
}
