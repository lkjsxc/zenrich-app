import { expect, it, vi } from "vitest";
import { cancelJob, enqueueJob, jobs } from "../src/ai/queue";
import { generate } from "../src/ai/providers";
import { localProvider } from "../src/ai/local-provider";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const task = (key: string, lane: "local" | "online" = "local") => ({
  key,
  lane,
  kind: "other" as const,
});

it("queues in order per lane, cancels a waiter and runs after failure", async () => {
  const called: string[] = [];
  const c = new AbortController();
  let fail!: (e: Error) => void;
  const first = enqueueJob(
    task("1"),
    c.signal,
    async () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  const second = enqueueJob(task("2"), c.signal, async () => called.push("2"));
  const third = enqueueJob(task("3"), c.signal, async () => called.push("3"));
  const fourth = enqueueJob(task("4"), c.signal, async () => called.push("4"));
  expect(jobs().map((j) => j.ahead)).toEqual([0, 1, 2, 3]);
  cancelJob(jobs()[1].id);
  await expect(second).rejects.toMatchObject({ name: "AbortError" });
  expect(jobs().map((j) => j.ahead)).toEqual([0, 1, 2]);
  await enqueueJob(task("remote", "online"), c.signal, async () =>
    called.push("remote"),
  );
  expect(called).toEqual(["remote"]);
  fail(new Error("failed"));
  await expect(first).rejects.toThrow("failed");
  await Promise.all([third, fourth]);
  expect(called).toEqual(["remote", "3", "4"]);
  expect(jobs()).toEqual([]);
});
it("waits for cancelled native work to settle before starting the next job", async () => {
  let release!: () => void;
  const c = new AbortController();
  const first = enqueueJob(task("a"), c.signal, async (signal) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    signal.throwIfAborted();
  });
  const called = vi.fn(async () => {});
  const second = enqueueJob(task("b"), new AbortController().signal, called);
  await Promise.resolve();
  cancelJob(jobs()[0].id);
  expect(called).not.toHaveBeenCalled();
  release();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  await second;
  expect(called).toHaveBeenCalledOnce();
});
it("serializes actual local requests without deadlocking a nested generation", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  try {
    const calls: string[] = [];
    let release!: () => void;
    invoke.mockImplementation(async (_, { params }) => {
      calls.push(params.prompt);
      if (params.prompt === "a")
        await new Promise<void>((r) => {
          release = r;
        });
      return { state: "done", result: params.prompt };
    });
    const c = new AbortController();
    const a = enqueueJob(task("summary"), c.signal, (s) =>
      generate(localProvider, "a", s),
    );
    const b = generate(localProvider, "b", c.signal);
    await vi.waitFor(() => expect(calls).toEqual(["a"]));
    release();
    expect(await Promise.all([a, b])).toEqual(["a", "b"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("serializes online calls, including a second run on the same agent", async () => {
  const { StudyAgent } = await import("../src/ai/agent");
  const p = {
    ...localProvider,
    baseUrl: "https://example.org/v1",
    model: "test",
  };
  const calls: string[] = [];
  let release!: () => void;
  vi.stubGlobal("window", {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: string, init: RequestInit) => {
      calls.push(String(init.body));
      if (calls.length === 1)
        await new Promise<void>((r) => {
          release = r;
        });
      return Response.json({
        choices: [
          {
            message: { role: "assistant", content: "OK" },
            finish_reason: "stop",
          },
        ],
      });
    }),
  );
  try {
    const agent = new StudyAgent(p);
    const first = agent.run("one", { notes: [] });
    const second = agent.run("two", { notes: [] });
    const third = generate(p, "three", new AbortController().signal);
    expect(jobs().map((j) => j.ahead)).toEqual([0, 1, 2]);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    release();
    await Promise.all([first, second, third]);
    expect(calls).toHaveLength(3);
    expect(calls[1]).toContain("two");
    expect(calls[2]).toContain("three");
  } finally {
    vi.unstubAllGlobals();
  }
});
