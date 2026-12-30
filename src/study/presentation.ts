import type { RunRecord } from "./model";
// Prefer the student's explicit choice. A later diagnostic run must not replace it.
export function chooseRun(runs: RunRecord[], selectedId?: string) {
  return (
    runs.find((r) => r.id === selectedId) ??
    [...runs].sort((a, b) => {
      const position = (r: RunRecord) =>
        r.plan.chapters.findIndex((c) => c.path === r.checkpoint.chapter);
      return (
        Number(a.status === "done") - Number(b.status === "done") ||
        position(b) - position(a) ||
        b.checkpoint.completed - a.checkpoint.completed ||
        b.updatedAt - a.updatedAt
      );
    })[0]
  );
}
export function runTitle(run: RunRecord) {
  return run.plan.courseTitle || `Course ${run.plan.course.split("/").pop()}`;
}
export function chapterTitle(run: RunRecord) {
  return (
    run.plan.chapters.find((c) => c.path === run.checkpoint.chapter)?.title ||
    "Saved chapter"
  );
}
export function materialTitle(run: RunRecord) {
  return (
    run.checkpoint.labels[run.checkpoint.index] ||
    "Ready to read the material list"
  );
}
/** Quizzes a fallback pick did not pass: the student redoes them on Study. */
export const failedQuizzes = (run: RunRecord) =>
  run.checkpoint.notices.filter((n) => n.failed);
/** Study calls most quizzes 【確認テスト】; the chapter tells them apart. */
export const noticeTitle = (
  run: RunRecord,
  n: RunRecord["checkpoint"]["notices"][number],
) => {
  const chapter = run.plan.chapters.find((c) =>
    n.url.startsWith(c.path + "/"),
  )?.title;
  return chapter ? `${chapter} · ${n.title}` : n.title;
};
export function runState(run: RunRecord) {
  if (run.status === "done") return "Videos & quizzes processed";
  if (run.status === "stopped") return "Stopped";
  if (run.status === "waiting") return "Waiting for free AI";
  if (/face|認証|authentication/i.test(run.checkpoint.message))
    return "Waiting for authentication";
  if (run.status === "paused") return "Paused";
  if (
    run.checkpoint.stalls &&
    ["navigating", "discovering"].includes(run.checkpoint.phase)
  )
    return "Reopening the page";
  if (
    run.checkpoint.phase === "solving" &&
    run.checkpoint.context?.status === "preparing"
  )
    return "Preparing lecture materials";
  return (
    (
      {
        playing: "Playing video",
        solving: "Preparing an answer",
        submitting: "Checking submission",
        navigating: "Opening next chapter",
        discovering: "Reading course chapters",
        prepared: "Answer ready",
      } as Record<string, string>
    )[run.checkpoint.phase] || "In progress"
  );
}
export function runNext(run: RunRecord, connected = false) {
  if (run.status === "done" && failedQuizzes(run).length)
    return "Redo the quizzes that were not passed and review your unsubmitted reports on ZEN Study. The university determines course completion.";
  if (run.status === "done")
    return "Review your unsubmitted reports on ZEN Study. The university determines course completion.";
  if (/face|認証|authentication/i.test(run.checkpoint.message))
    return "Complete the official authentication on ZEN Study, then resume.";
  if (run.status === "waiting" && !connected)
    return "Open ZEN Study and resume to restore this wait.";
  if (run.status === "waiting")
    return "Keep the Study tab open. The free connection is checked again at the time shown.";
  if (["paused", "stopped"].includes(run.status))
    return "Open the chapter, then choose Resume in the Zenrich panel.";
  return "Keep the ZEN Study tab open. You can switch tabs or close this workspace. Pause and Stop are available in the Study panel.";
}
/** Where the saved chapter sits in the course: "Chapter 5 of 15". */
export function chapterProgress(run: RunRecord) {
  const of = run.plan.chapters.length;
  const at =
    run.plan.chapters.findIndex((c) => c.path === run.checkpoint.chapter) + 1;
  return at > 0 && of > 1 ? { at, of } : null;
}
