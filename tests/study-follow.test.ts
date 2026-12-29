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

const MOVIE = "/courses/42/chapters/1/movie/7";
function watching(movie = MOVIE, completed = 0) {
  const record = run(completed);
  record.checkpoint.phase = "playing";
  record.checkpoint.materialUrl = movie;
  return record;
}

describe("transcripts as you go", () => {
  let tasks: DesktopTask[];
  let release: (() => void)[];
  let busy: boolean;
  const make = () =>
    createFollower({
      delay: 1000,
      lead: 10000,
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

  it("transcribes the lecture that is playing, once, before it is finished", async () => {
    const f = make();
    f.observe(watching(), true);
    await vi.advanceTimersByTimeAsync(9999);
    expect(tasks).toEqual([]);
    f.observe(watching(), true);
    await vi.advanceTimersByTimeAsync(1);
    expect(tasks).toEqual([{ kind: "lecture", movie: MOVIE, run: "run-1" }]);
    expect(f.state()).toMatchObject({ running: true, movie: MOVIE });
    release[0]();
    f.observe(watching(), true);
    await vi.advanceTimersByTimeAsync(60000);
    expect(tasks).toHaveLength(1);
  });

  it("starts over when the run is paused before the lecture's pass began", async () => {
    const f = make();
    f.observe(watching(), true);
    await vi.advanceTimersByTimeAsync(5000);
    f.observe({ ...watching(), status: "paused" }, true);
    await vi.advanceTimersByTimeAsync(60000);
    expect(tasks).toEqual([]);
    f.observe(watching(), true);
    await vi.advanceTimersByTimeAsync(10000);
    expect(tasks).toHaveLength(1);
  });

  it("puts the playing lecture before a longer pass over the course", async () => {
    const f = createFollower({
      delay: 1000,
      busy: () => false,
      task: (task, signal) =>
        new Promise<void>((resolve) => {
          tasks.push(task);
          release.push(resolve);
          signal.addEventListener("abort", () => resolve());
        }),
    });
    f.observe(run(0), true);
    f.observe(run(1), true);
    await vi.advanceTimersByTimeAsync(1000);
    f.observe(watching(MOVIE, 1), true);
    await vi.advanceTimersByTimeAsync(10001);
    expect(tasks.map((t) => t.kind)).toEqual(["follow", "lecture"]);
    release[1]();
    await vi.advanceTimersByTimeAsync(1000);
    expect(tasks.map((t) => t.kind)).toEqual(["follow", "lecture", "follow"]);
  });

  it("lets the quiz wait for the lecture's pass instead of starting it over", async () => {
    const f = make();
    f.observe(watching(), true);
    await vi.advanceTimersByTimeAsync(10000);
    const seen: string[] = [];
    let settled: boolean | undefined;
    const signal = new AbortController().signal;
    void f
      .settle("run-1", signal, (m) => seen.push(m))
      .then((v) => (settled = v));
    await vi.advanceTimersByTimeAsync(5000);
    expect(settled).toBeUndefined();
    expect(seen).toContain("Transcribing lecture 1/1…");
    release[0]();
    await vi.advanceTimersByTimeAsync(400);
    expect(settled).toBe(true);
    // Nothing to wait for: the caller stops other passes as before.
    expect(await f.settle("run-1", signal, () => {})).toBe(false);
  });

  it("does not wait for the pass of an earlier lecture", async () => {
    const f = make();
    f.observe(watching(), true);
    await vi.advanceTimersByTimeAsync(10000);
    f.observe(watching("/courses/42/chapters/1/movie/8"), true);
    expect(
      await f.settle("run-1", new AbortController().signal, () => {}),
    ).toBe(false);
  });

  it("does not retry a failed lecture by itself", async () => {
    const f = createFollower({
      busy: () => false,
      task: async (task) => {
        tasks.push(task);
        throw new Error("Study is temporarily unavailable.");
      },
    });
    f.observe(watching(), true);
    await vi.advanceTimersByTimeAsync(10000);
    f.observe(watching(), true);
    await vi.advanceTimersByTimeAsync(120000);
    expect(tasks).toHaveLength(1);
    expect(f.state()).toMatchObject({ running: false, movie: MOVIE });
    expect(f.state().error).toContain("temporarily unavailable");
  });

  it("retries the lecture whose pass failed, not only the watched ones", async () => {
    const f = createFollower({
      busy: () => false,
      task: async (task) => {
        if (tasks.push(task) === 1)
          throw new Error("Study is temporarily unavailable.");
      },
    });
    f.observe(watching(), true);
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.state().error).toContain("temporarily unavailable");
    // The panel's Retry button.
    f.request("42", "run-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(tasks[1]).toEqual({ kind: "lecture", movie: MOVIE, run: "run-1" });
    // Nothing failed now: the course is read again, as before.
    f.request("42", "run-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(tasks[2]).toEqual({ kind: "follow", course: "42", run: "run-1" });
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
