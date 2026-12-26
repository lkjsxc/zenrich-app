import { installDesktopRuntime } from "./desktop-runtime";
import { discoverAndSaveCourse } from "./save";
import { runCollection } from "./runner";
import { prepareSpeech, transcribeLocally } from "./audio";
import { refreshCourses, refreshDeadlines } from "../study/catalog";
import { collectPlayingLecture, prepareQuizContext } from "../study/context";
import { applyAiState } from "../study/checkpoint";
import { quizPictures } from "../study/quiz-pictures";
import { quizSchema } from "../ai/study";
import { MAX_PICTURES, pictureSourceSchema } from "../ai/pictures";
import { isLocalProvider } from "../ai/local-provider";
import { db, getSettings } from "../core/db";
import { z } from "zod";

async function collect(
  id: string,
  signal: AbortSignal,
  progress: (message: string) => void,
  ownerRunId?: string,
) {
  await runCollection(id, {
    signal,
    ownerRunId,
    progress: async (message) => {
      progress(message);
    },
  });
  const job = await db.archiveJobs.get(id);
  if (job?.status === "paused" && !signal.aborted) throw new Error(job.message);
  return id;
}

/**
 * Collect what a Study run has completed: Study's own records decide which
 * lectures are finished (discovery lists only passed videos), and the saved
 * collection keeps the student's exclusions and finished text.
 */
async function follow(
  course: string,
  run: string | undefined,
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const saved = await db.courseArchives
    .where("courseId")
    .equals(course)
    .sortBy("updatedAt");
  const archive = await discoverAndSaveCourse(
    course,
    signal,
    progress,
    saved.at(-1)?.id,
  );
  if (!archive.items.some((i) => i.selected && i.status !== "done"))
    return archive.id;
  const owner = run ? await db.studyRuns.get(run) : undefined;
  const active = owner && ["running", "waiting"].includes(owner.status);
  try {
    return await collect(
      archive.id,
      signal,
      progress,
      active ? owner.id : undefined,
    );
  } catch (e) {
    // The run finished between the check and the claim: collect unowned.
    if (
      active &&
      e instanceof Error &&
      e.message === "The owning Study run is no longer active."
    )
      return collect(archive.id, signal, progress);
    throw e;
  }
}

/**
 * Before a quiz of a running Study run: collect the preceding lecture and its
 * materials (reusing finished text) and save the exact request text on the
 * run. The workspace checks it and sends it to the student's AI connection.
 */
async function quizContext(
  run: string,
  raw: unknown,
  shown: unknown,
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const quiz = quizSchema.parse(raw);
  const sources =
    z.array(pictureSourceSchema).max(MAX_PICTURES).safeParse(shown).data ?? [];
  const record = await db.studyRuns.get(run);
  if (!record || !["running", "waiting"].includes(record.status))
    throw new Error("Run paused.");
  // First, because their signed addresses expire while a lecture is read.
  const pictures = sources.length
    ? await quizPictures(
        sources,
        isLocalProvider((await getSettings()).provider),
        signal,
      )
    : [];
  // Connection budgets are checked by the workspace, which owns them.
  const { context } = await prepareQuizContext(
    record,
    quiz,
    signal,
    async (message) => progress(message),
  );
  signal.throwIfAborted();
  await db.transaction("rw", db.studyRuns, async () => {
    const r = await db.studyRuns.get(run);
    if (!r) throw new Error("Run paused.");
    await db.studyRuns.put(
      applyAiState(r, {
        context: { ...context, ...(pictures.length ? { pictures } : {}) },
        message: "Lecture and materials ready.",
      }),
    );
  });
}

installDesktopRuntime(async (task, signal, progress) => {
  switch (task.kind) {
    case "discover":
      return (
        await discoverAndSaveCourse(
          task.course,
          signal,
          progress,
          task.preferredId,
        )
      ).id;
    case "courses":
      await refreshCourses(signal, progress);
      return undefined;
    case "deadlines":
      progress("Reading Study deadlines…");
      await refreshDeadlines(signal);
      return undefined;
    case "transcribe": {
      const note = await db.notes.get(task.note);
      const media = note?.mediaId
        ? await db.media.get(note.mediaId)
        : undefined;
      if (!note || !media) throw new Error("The recording was removed.");
      await transcribeLocally(note, media, signal, progress, task.restart);
      return undefined;
    }
    case "prepareSpeech":
      await prepareSpeech(signal, progress);
      return undefined;
    case "follow":
      return follow(task.course, task.run, signal, progress);
    case "collect":
      return collect(task.id, signal, progress);
    case "lecture": {
      const record = await db.studyRuns.get(task.run);
      if (!record || !["running", "waiting"].includes(record.status))
        return undefined;
      await collectPlayingLecture(record, task.movie, signal, async (message) =>
        progress(message),
      );
      return undefined;
    }
    case "quizContext":
      await quizContext(task.run, task.quiz, task.pictures, signal, progress);
      return undefined;
  }
});
