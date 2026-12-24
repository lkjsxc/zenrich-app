import { useSyncExternalStore } from "react";
import type { DesktopTask } from "../archive/desktop-runtime";
import type { RunRecord } from "./model";

/**
 * Transcripts as you go (desktop app). While a Study run plays a course in a
 * Zenrich tab, each newly finished lecture is collected in the background:
 * the private collector re-reads the course from Study (only lectures Study
 * itself marks as passed are listed), downloads what is new, transcribes it
 * locally and saves the text to Library. Finished text is reused, so a later
 * pass only processes what is new.
 *
 * Requests are coalesced: one collection at a time, and progress during a
 * collection schedules exactly one more pass after it.
 */

export type FollowState = {
  /** A background collection is running now. */
  running: boolean;
  /** The latest collector message, for the Study panel. */
  progress: string;
  error: string;
  /** Course ID (digits) of the latest pass. */
  course?: string;
  /** When the latest pass finished without an error. */
  finishedAt?: number;
};

export type FollowDeps = {
  task: (
    task: DesktopTask,
    signal: AbortSignal,
    progress: (message: string) => void,
  ) => Promise<unknown>;
  /** Another desktop task holds the single collector slot. */
  busy: () => boolean;
  delay?: number;
  retry?: number;
};

type Pending = { course: string; run?: string };

export function createFollower(deps: FollowDeps) {
  const delay = deps.delay ?? 20_000;
  const retry = deps.retry ?? 60_000;
  let state: FollowState = { running: false, progress: "", error: "" };
  const listeners = new Set<() => void>();
  const patch = (update: Partial<FollowState>) => {
    state = { ...state, ...update };
    listeners.forEach((l) => l());
  };
  /** Completed count already scheduled for, per run. */
  const seen = new Map<string, number>();
  let pending: Pending | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;

  const arm = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, ms);
  };

  async function flush() {
    if (!pending || controller) return;
    if (deps.busy()) return arm(retry);
    const next = pending;
    pending = undefined;
    controller = new AbortController();
    patch({
      running: true,
      course: next.course,
      error: "",
      progress: "Checking Study for finished lectures…",
    });
    try {
      await deps.task(
        { kind: "follow", course: next.course, run: next.run },
        controller.signal,
        (progress) => {
          if (progress) patch({ progress });
        },
      );
      // A stopped collection also ends without an error (desktop-entry.ts).
      patch({
        running: false,
        progress: "",
        ...(controller.signal.aborted ? {} : { finishedAt: Date.now() }),
      });
    } catch (e) {
      const aborted = controller.signal.aborted;
      patch({
        running: false,
        progress: "",
        error: aborted
          ? ""
          : e instanceof Error
            ? e.message
            : "Transcripts could not be saved.",
      });
      // Another task took the collector slot first; try again later.
      if (!aborted && deps.busy()) pending ??= next;
    } finally {
      controller = undefined;
    }
    if (pending) arm(delay);
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: () => state,
    /** Watch a run's saved checkpoint; a new completion schedules a pass. */
    observe(record: RunRecord | undefined, enabled: boolean) {
      if (!record) return;
      const before = seen.get(record.id);
      const completed = record.checkpoint.completed;
      seen.set(record.id, Math.max(before ?? completed, completed));
      if (!enabled || before === undefined || completed <= before) return;
      const course = record.plan.course.split("/").pop() ?? "";
      if (!/^\d+$/.test(course)) return;
      // The latest run owns the next pass; a second course replaces the first
      // only when the first has not started (its lectures are collected on its
      // next completion or from Archive).
      pending = {
        course,
        run: ["running", "waiting"].includes(record.status)
          ? record.id
          : undefined,
      };
      arm(delay);
    },
    /** Collect now, for an explicit retry. */
    request(course: string, run?: string) {
      pending = { course, run };
      arm(0);
    },
    /** Stop the running pass and drop scheduled ones for this course. */
    async stop(course?: string) {
      if (!course || pending?.course === course) pending = undefined;
      if (!pending && timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (controller && (!course || state.course === course)) {
        controller.abort();
        const deadline = Date.now() + 15_000;
        while (controller && Date.now() < deadline)
          await new Promise((r) => setTimeout(r, 100));
      }
    },
    /** For tests. */
    reset() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      pending = undefined;
      seen.clear();
      state = { running: false, progress: "", error: "" };
    },
  };
}

export type Follower = ReturnType<typeof createFollower>;

export function useFollower(follower: Follower) {
  return useSyncExternalStore(follower.subscribe, follower.state);
}
