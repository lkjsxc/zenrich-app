import { useSyncExternalStore } from "react";
import type { DesktopTask } from "../archive/desktop-runtime";
import type { RunRecord } from "./model";

/**
 * Transcripts as you go (desktop app). While a Study run plays a lecture in a
 * Zenrich tab, that lecture is collected in the background, so its text is
 * ready when the quiz after it is reached (owner, 2026-12-26). After each
 * completion a second kind of pass re-reads the course from Study and
 * collects every other finished lecture that Library does not have yet.
 * Finished text is reused, so a pass only processes what is new.
 *
 * One pass runs at a time. The lecture that is playing goes first: it stops a
 * running course pass, which continues afterwards. Progress during a pass
 * schedules exactly one more pass after it. A pass that fails never affects
 * the run; the quiz collects the lecture itself then.
 */

export type FollowState = {
  /** A background collection is running now. */
  running: boolean;
  /** The latest collector message, for the Study panel. */
  progress: string;
  error: string;
  /** Course ID (digits) of the latest pass. */
  course?: string;
  /** The playing lecture's address, when the running pass is for it. */
  movie?: string;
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
  idle?: (signal: AbortSignal) => Promise<boolean>;
  delay?: number;
  /** Lets the player load before its lecture is read a second time. */
  lead?: number;
  retry?: number;
};

type Pending = { course: string; run?: string; movie?: undefined };
type Lecture = { course: string; run: string; movie: string };

export function createFollower(deps: FollowDeps) {
  const delay = deps.delay ?? 0;
  const lead = deps.lead ?? 0;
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
  /** The lecture playing now, until its pass starts. */
  let lecture: Lecture | undefined;
  /** The latest lecture each run played, whether or not its pass started. */
  const playing = new Map<string, string>();
  /** What the running pass is for. */
  let current: Pending | Lecture | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;

  let queued: AbortController | undefined;
  let finished: Promise<void> | undefined;
  const arm = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, ms);
  };

  async function flush() {
    const next = lecture ?? pending;
    if (!next) return;
    if (controller) {
      // Its finished work is saved; the rest continues after this lecture.
      if (lecture && current && current.movie === undefined) {
        pending ??= current;
        controller.abort();
      }
      return;
    }
    if (deps.busy()) {
      if (!deps.idle) return arm(retry);
      if (queued) return;
      const waiting = (queued = new AbortController());
      await deps.idle(waiting.signal).catch(() => false);
      if (queued !== waiting) return;
      queued = undefined;
      return arm(0);
    }
    if (next === lecture) lecture = undefined;
    else pending = undefined;
    current = next;
    const movie = next.movie;
    controller = new AbortController();
    let done!: () => void;
    finished = new Promise<void>((resolve) => {
      done = resolve;
    });
    patch({
      running: true,
      course: next.course,
      movie,
      error: "",
      progress: movie
        ? "Preparing the transcript of the lecture that is playing…"
        : "Checking Study for finished lectures…",
    });
    try {
      await deps.task(
        next.movie
          ? { kind: "lecture", movie: next.movie, run: next.run }
          : { kind: "follow", course: next.course, run: next.run },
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
      if (!aborted && deps.busy()) {
        if (next.movie !== undefined) lecture ??= next;
        else pending ??= next;
      }
    } finally {
      controller = undefined;
      current = undefined;
      finished = undefined;
      done();
    }
    if (lecture) arm(0);
    else if (pending) arm(delay);
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: () => state,
    /** Watch a run's checkpoint: a lecture that starts playing and a new
     * completion each schedule a pass. */
    observe(record: RunRecord | undefined, enabled: boolean) {
      if (!record) return;
      const before = seen.get(record.id);
      const completed = record.checkpoint.completed;
      seen.set(record.id, Math.max(before ?? completed, completed));
      const course = record.plan.course.split("/").pop() ?? "";
      if (!enabled || !/^\d+$/.test(course)) return;
      if (lecture?.run === record.id && record.status !== "running") {
        // Paused before its pass started: the resumed video schedules it.
        playing.delete(record.id);
        lecture = undefined;
      }
      const movie = record.checkpoint.materialUrl;
      if (
        record.status === "running" &&
        record.checkpoint.phase === "playing" &&
        /\/movie\/\d+$/.test(movie) &&
        playing.get(record.id) !== movie
      ) {
        playing.set(record.id, movie);
        lecture = { course, run: record.id, movie };
        arm(lead);
      }
      if (before === undefined || completed <= before) return;
      // The latest run owns the next pass; a second course replaces the first
      // only when the first has not started (its lectures are collected on its
      // next completion or from Archive).
      pending = {
        course,
        run: ["running", "waiting"].includes(record.status)
          ? record.id
          : undefined,
      };
      if (!lecture) arm(delay);
    },
    /** Collect now, for an explicit retry. */
    request(course: string, run?: string) {
      const { error, movie } = state;
      // A course pass skips the lecture that is still playing, so a failed
      // pass for it is repeated as it was.
      if (
        error &&
        movie &&
        run &&
        state.course === course &&
        playing.get(run) === movie
      )
        lecture = { course, run, movie };
      else pending = { course, run };
      arm(0);
    },
    /**
     * A quiz needs the lecture this run just played. If its pass is running,
     * wait for it to end, well or not; true when there was one to wait for.
     */
    async settle(
      run: string,
      signal: AbortSignal,
      progress: (message: string) => void,
    ) {
      const mine = controller;
      if (
        !mine ||
        !current ||
        !current.movie ||
        current.run !== run ||
        current.movie !== playing.get(run)
      )
        return false;
      // The quiz comes first; the next completion schedules the course again.
      lecture = pending = undefined;
      await new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        const notify = () => progress(state.progress);
        const finish = () => {
          listeners.delete(notify);
          signal.removeEventListener("abort", finish);
          if (signal.aborted) reject(signal.reason);
          else resolve();
        };
        listeners.add(notify);
        signal.addEventListener("abort", finish, { once: true });
        void finished!.then(finish);
        notify();
      });
      return true;
    },
    /** Stop the running pass and drop scheduled ones for this course. */
    async stop(course?: string) {
      if (!course || pending?.course === course) pending = undefined;
      if (!course || lecture?.course === course) {
        // Not started: turning transcripts on again may still collect it.
        if (lecture) playing.delete(lecture.run);
        lecture = undefined;
      }
      if (!pending && !lecture) {
        queued?.abort();
        queued = undefined;
        clearTimeout(timer);
        timer = undefined;
      }
      if (controller && (!course || state.course === course)) {
        controller.abort();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 15000);
          void finished!.then(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    },
    /** For tests. */
    reset() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      pending = lecture = undefined;
      seen.clear();
      playing.clear();
      state = { running: false, progress: "", error: "" };
    },
  };
}

export type Follower = ReturnType<typeof createFollower>;

export function useFollower(follower: Follower) {
  return useSyncExternalStore(follower.subscribe, follower.state);
}
