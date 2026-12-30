import { isLocalProvider } from "../ai/local-provider";
import { z } from "zod";
import type { Provider } from "../core/schema";
import { MAX_PICTURES, pictureSchema } from "../ai/pictures";
import { quizSchema, solutionSchema } from "../ai/study";
import { version } from "../../package.json";

export const STUDY_VERSION = version;
export const MAX_MATERIALS = 1000;
export const MAX_ATTEMPTS = 500;
/** Tries after a wrong answer to one quiz (owner, 2026-12-25). */
export const MAX_QUIZ_RETRIES = 5;
export const coursePath = (path: string) =>
  path.match(/^\/courses\/\d+(?=\/|$)/)?.[0] ?? null;
/**
 * A planned navigation reached its page. Study may answer a material's
 * address with the chapter's list; the run then opens the material from there.
 */
export const arrivedAt = (target: string, path: string) =>
  path === target ||
  (/\/(?:movie|exercise)\/\d+$/.test(target) &&
    path === target.replace(/\/(?:movie|exercise)\/\d+$/, ""));
const course = z.string().regex(/^\/courses\/\d+$/);
const chapter = z.string().regex(/^\/courses\/\d+\/chapters\/\d+$/);
export const runPlanSchema = z
  .object({
    course,
    courseTitle: z.string().max(500).optional(),
    chapters: z
      .array(z.object({ path: chapter, title: z.string().max(500) }))
      .max(100),
    originChapter: chapter,
    start: z.number().int().min(0).max(999),
    scope: z.enum(["chapter", "course"]),
    quizzes: z.boolean(),
  })
  .strict()
  .refine(
    (p) =>
      p.originChapter.startsWith(p.course + "/") &&
      p.chapters.every((c) => c.path.startsWith(p.course + "/")),
  );
export type RunPlan = z.infer<typeof runPlanSchema>;
const checkpointPhase = z.enum([
  "ready",
  "discovering",
  "navigating",
  "opening",
  "opening-next",
  "playing",
  "video-ended",
  "solving",
  "prepared",
  "submitting",
  "passed",
  "closing",
  "advancing",
  "waiting",
  "paused",
  "done",
  "stopped",
]);
export const studyContextSchema = z.object({
  status: z.enum(["preparing", "ready", "error"]),
  sources: z
    .array(z.object({ id: z.string(), title: z.string(), url: z.string() }))
    .max(10000),
  fingerprint: z.string().max(100),
  // Exact serialized request, retained for the most recent prepared question.
  prompt: z.string().max(4_000_000),
  /** The pictures of that question, sent with it to an AI that can see. */
  pictures: z.array(pictureSchema).max(MAX_PICTURES).optional(),
  error: z.string().max(5000).optional(),
});
export type StudyContext = z.infer<typeof studyContextSchema>;
export const checkpointSchema = z
  .object({
    chapter: z.string().max(300),
    index: z.number().int().min(0).max(1000),
    labels: z.array(z.string().max(1000)).max(1000),
    phase: checkpointPhase,
    reconciling: z.boolean().optional(),
    reconcilePhase: checkpointPhase.optional(),
    target: z.string().max(300).default(""),
    materialUrl: z.string().max(1000).default(""),
    /** The video whose page was reloaded because its player was stuck. */
    reloaded: z.string().max(1000).default(""),
    /** Times in a row the page was opened again because it did not go on. */
    stalls: z.number().int().min(0).default(0),
    completed: z.number().int().min(0).max(MAX_MATERIALS),
    skipped: z.number().int().min(0).max(MAX_MATERIALS),
    attempts: z.number().int().min(0).max(MAX_ATTEMPTS),
    reports: z
      .array(z.object({ chapter, title: z.string().max(500) }))
      .max(500),
    message: z.string().max(5000),
    /** Quizzes answered without a confident AI answer, newest last, for the run log. */
    notices: z
      .array(
        z.object({
          title: z.string().max(500),
          /** "confident": listed only because Study did not pass it. */
          basis: z.enum(["unsure", "excerpts", "guess", "confident"]),
          detail: z.string().max(1000),
          /** The quiz's page, so that a resumed run recognizes it. */
          url: z.string().max(1000).default(""),
          /** Not passed and not tried again; the student redoes it on Study. */
          failed: z.boolean().default(false),
        }),
      )
      .max(MAX_MATERIALS)
      .default([]),
    resumeAt: z.number().finite().nonnegative().default(0),
    nextActionAt: z.number().optional(),
    question: z.string().max(100).default(""),
    answer: solutionSchema.nullable().default(null),
    /** The question the prepared answer was chosen for. Study can collapse a
     * saved choice so its other options are no longer shown; this lets the
     * runner still confirm that view before submitting it. */
    quiz: quizSchema.nullable().default(null),
    /** In "submitting": whether the answer button was pressed. False only
     * between saving the phase and the press, when nothing was sent yet. */
    sent: z.boolean().default(true),
    /** Wrong answers to the quiz at `url`, oldest first: for each question
     * the text of the chosen option. None of them is submitted again. */
    wrong: z
      .object({
        url: z.string().max(1000),
        answers: z.array(z.array(z.string().max(3000)).max(20)).max(20),
      })
      .nullable()
      .default(null),
    context: studyContextSchema.optional(),
    retries: z
      .record(
        z.string().max(100),
        z.object({
          failures: z.number().int().min(0).max(4),
          until: z.number().finite().nonnegative(),
          exhausted: z.boolean(),
        }),
      )
      .default({}),
  })
  .strict()
  .transform(({ nextActionAt: _obsolete, ...checkpoint }) => checkpoint);
export type RunCheckpoint = z.infer<typeof checkpointSchema>;
export const runRecordSchema = z
  .object({
    id: z.string().uuid(),
    plan: runPlanSchema,
    checkpoint: checkpointSchema,
    session: z.string().max(100),
    tabId: z.number().int(),
    updatedAt: z.number().finite(),
    status: z.enum(["running", "paused", "waiting", "stopped", "done"]),
  })
  .strict();
export type RunRecord = z.infer<typeof runRecordSchema>;
export function newRun(plan: RunPlan): RunRecord {
  return {
    id: crypto.randomUUID(),
    plan,
    session: "",
    tabId: -1,
    updatedAt: Date.now(),
    status: "paused",
    checkpoint: {
      chapter: plan.originChapter,
      index: plan.start,
      labels: [],
      phase: plan.scope === "course" ? "discovering" : "ready",
      target: "",
      materialUrl: "",
      reloaded: "",
      stalls: 0,
      completed: 0,
      skipped: 0,
      attempts: 0,
      reports: [],
      message: "Preparing the course…",
      notices: [],
      resumeAt: 0,
      question: "",
      answer: null,
      quiz: null,
      sent: true,
      wrong: null,
      retries: {},
    },
  };
}
export type ProviderProfile = {
  id: string;
  label: string;
  provider: Provider;
  freeTier?: { project: string; verifiedAt: number };
};
export function isAutomaticFreeProfile(p: ProviderProfile) {
  if (isLocalProvider(p.provider)) return true;
  const base = p.provider.baseUrl.replace(/\/$/, "");
  return (
    (p.provider.protocol === "openai" &&
      base === "https://openrouter.ai/api/v1" &&
      p.provider.freeOnly === true &&
      (p.provider.model.endsWith(":free") ||
        p.provider.model === "openrouter/free")) ||
    (p.provider.protocol === "gemini" &&
      base === "https://generativelanguage.googleapis.com/v1beta" &&
      p.provider.model === "gemini-3.8-flash" &&
      !!p.freeTier?.project &&
      Number.isFinite(p.freeTier.verifiedAt))
  );
}
