import { db } from "../core/db";
import { newRun, type RunPlan, type RunRecord } from "./model";

/**
 * Rules for accepting a checkpoint from a page runner, shared by the Edge
 * extension's broker and the desktop app. A page only reports what it saw;
 * counters never go backwards, the AI controller's retry state and lecture
 * context are never replaced by a page snapshot, and a paused or stopped run
 * cannot be restarted by a late save.
 */
export function mergeCheckpoint(old: RunRecord, next: RunRecord) {
  const o = old.checkpoint,
    n = next.checkpoint;
  n.attempts = Math.max(o.attempts, n.attempts);
  n.completed = Math.max(o.completed, n.completed);
  n.skipped = Math.max(o.skipped, n.skipped);
  n.nextActionAt = Math.max(o.nextActionAt || 0, n.nextActionAt);
  if (o.question === n.question) n.retries = o.retries;
  n.context = o.context;
  if (old.status === "paused" && ["running", "waiting"].includes(next.status))
    throw new Error("Run paused. Resume explicitly before continuing.");
  if (old.status === "stopped" && next.status !== "stopped")
    throw new Error("Run stopped.");
  next.updatedAt = Date.now();
  return next;
}

// Source bodies and the exact prompt are private workspace data, never page data.
export const pageRecord = (r: RunRecord): RunRecord => ({
  ...r,
  checkpoint: {
    ...r.checkpoint,
    ...(r.checkpoint.context
      ? { context: { ...r.checkpoint.context, prompt: "" } }
      : {}),
  },
});

/** A new run keeps the course's pacing floor from every earlier run. */
export async function createRun(plan: RunPlan) {
  const r = newRun(plan);
  const previous = await db.studyRuns
    .where("plan.course")
    .equals(r.plan.course)
    .toArray();
  r.checkpoint.nextActionAt = Math.max(
    0,
    ...previous.map((p) => p.checkpoint.nextActionAt || 0),
  );
  return r;
}

/** Claims a run for a page, unless another collection for its course is running. */
export async function claimRun(r: RunRecord, session: string, tabId: number) {
  await db.transaction("rw", [db.studyRuns, db.archiveJobs], async () => {
    const collection = await db.archiveJobs
      .where("courseId")
      .equals(r.plan.course.split("/").pop()!)
      .toArray();
    if (
      collection.some(
        (j) =>
          j.status === "running" &&
          j.ownerRunId !== r.id &&
          Date.now() - j.updatedAt < 30000,
      )
    )
      throw new Error("Stop collection for this course before starting Study.");
    r.session = session;
    r.tabId = tabId;
    r.status = "running";
    r.updatedAt = Date.now();
    await db.studyRuns.put(r);
  });
  return r;
}
