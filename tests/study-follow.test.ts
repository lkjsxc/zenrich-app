import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFollower } from "../src/study/follow";
import { newRun, type RunRecord } from "../src/study/model";
import type { DesktopTask } from "../src/archive/desktop-runtime";

function run(completed: number, status: RunRecord["status"] = "running") {
  const record = newRun({
    course: "/courses/42",
    originChapter: "/courses/42/chapters/1",
    chapters: [],
    start: 0,
    scope: "course",
    quizzes: false,
  });
  record.id = "run-1";
  record.status = status;
  record.checkpoint.completed = completed;
  return record;
}

describe("transcripts as you go", () => {
  let tasks: DesktopTask[];
  let release: (() => void)[];
  let busy: boolean;
  const make = () =>
    createFollower({
      delay: 1000,
      retry: 5000,
      busy: () => busy,
      task: (task, _signal, progress) => {
        tasks.push(task);
        progress("Transcribing lecture 1/1…");
        return new Promise<void>((resolve) => release.push(resolve));
      },
    });
  beforeEach(() => {
    vi.useFakeTimers();
    tasks = [];
    release = [];
    busy = false;
  });
  afterEach(() => vi.useRealTimers());

  it("collects after a new completion, not on first sight of a run", async () => {
    const f = make();
    f.observe(run(3), true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(tasks).toEqual([]);
    f.observe(run(4), true);
    await vi.advanceTimersByTimeAsync(999);
    expect(tasks).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(tasks).toEqual([{ kind: "follow", course: "42", run: "run-1" }]);
    expect(f.state()).toMatchObject({
      running: true,
      course: "42",
      progress: "Transcribing lecture 1/1…",
    });
    release[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.state().running).toBe(false);
    expect(f.state().finishedAt).toBeTypeOf("number");
  });

  it("runs one more pass for completions during a pass", async () => {
    const f = make();
    f.observe(run(0), true);
    f.observe(run(1), true);
    await vi.advanceTimersByTimeAsync(1000);
    f.observe(run(2), true);
    f.observe(run(3, "done"), true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(tasks).toHaveLength(1);
    release[0]();
    await vi.advanceTimersByTimeAsync(1000);
    // The run has ended, so the last pass is not owned by it.
    expect(tasks).toEqual([
      { kind: "follow", course: "42", run: "run-1" },
      { kind: "follow", course: "42", run: undefined },
    ]);
  });

  it("does nothing when switched off and waits while the collector is busy", async () => {
    const f = make();
    f.observe(run(0), false);
    f.observe(run(1), false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(tasks).toEqual([]);
    busy = true;
    f.observe(run(2), true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(tasks).toEqual([]);
    busy = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(tasks).toHaveLength(1);
  });

  it("keeps the error for a retry and stops on request", async () => {
    const f = createFollower({
      delay: 10,
      busy: () => false,
      task: (_task, signal) =>
        new Promise((_resolve, reject) => {
          if (tasks.push(_task) === 1)
            return reject(new Error("Open ZEN Study in Zenrich and sign in."));
          signal.addEventListener("abort", () =>
            reject(new Error("Collection stopped.")),
          );
        }),
    });
    f.observe(run(0), true);
    f.observe(run(1), true);
    await vi.advanceTimersByTimeAsync(10);
    expect(f.state()).toMatchObject({
      running: false,
      error: "Open ZEN Study in Zenrich and sign in.",
    });
    f.request("42");
    await vi.advanceTimersByTimeAsync(0);
    expect(f.state().running).toBe(true);
    const stopped = f.stop("42");
    await vi.advanceTimersByTimeAsync(200);
    await stopped;
    // A stop is not an error the student has to act on.
    expect(f.state()).toMatchObject({ running: false, error: "" });
  });
});
