import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { RunRecord } from "../src/study/model";
const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  settings: vi.fn(),
  key: vi.fn(() => "test-key"),
  solve: vi.fn(),
  restore: vi.fn(async () => {}),
  useSession: vi.fn(),
  invalidate: undefined as undefined | ((id: string) => void),
}));
vi.mock("../src/ai/credentials", () => ({
  credentials: {
    restore: mocks.restore,
    useSession: mocks.useSession,
    onInvalidate: (fn: (id: string) => void) => (mocks.invalidate = fn),
  },
}));
vi.mock("../src/ai/providers", () => ({ profileKey: mocks.key }));
vi.mock("../src/core/db", () => ({
  getSettings: mocks.settings,
}));
const remote = {
  provider: {
    protocol: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "test:free",
    freeOnly: true,
    contextChars: 16000,
  },
};
vi.mock("../src/study/context", () => ({ prepareQuizContext: mocks.prepare }));
vi.mock("../src/study/pool", () => ({ solveWithPool: mocks.solve }));
import { localProvider } from "../src/ai/local-provider";
import { startStudyRuntime } from "../src/study/runtime";
let messages: ((m: unknown) => void)[];
let sends: any[];
const record = {
  id: "run",
  status: "running",
  checkpoint: { materialUrl: "/courses/1/chapters/2/exercise/3" },
} as RunRecord;
const quiz = {
  title: "Q",
  statement: "Which?",
  questions: [
    { id: "q1", text: "Choose", kind: "single", options: ["a", "b"] },
  ],
};
const context = {
  status: "ready",
  sources: [],
  fingerprint: "hash",
  prompt: "complete prompt",
};
const event = (m: unknown) => messages.forEach((fn) => fn(m));
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.settings.mockResolvedValue(remote);
  messages = [];
  sends = [];
  vi.stubGlobal("chrome", {
    runtime: {
      connect: () => ({
        onMessage: {
          addListener: (fn: (m: unknown) => void) => messages.push(fn),
        },
        onDisconnect: { addListener: () => {} },
        postMessage: (m: any) => {
          sends.push(m);
          if (["hello", "ai-state", "stop", "idle"].includes(m.type))
            queueMicrotask(() =>
              event({ type: "reply", id: m.id, data: true }),
            );
        },
      }),
    },
  });
  vi.useFakeTimers();
  mocks.prepare.mockResolvedValue({ notes: "lecture and attachment", context });
  mocks.solve.mockResolvedValue({
    certain: true,
    explanation: "Based on lecture",
    answers: [{ id: "q1", choices: [1], text: "" }],
  });
  startStudyRuntime();
  await vi.advanceTimersByTimeAsync(0);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("prepares complete lecture context before invoking AI, independently of a workspace", async () => {
  event({ type: "progress", record });
  event({ type: "solve", id: "question", record, quiz });
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.prepare).toHaveBeenCalledOnce();
  expect(mocks.solve).toHaveBeenCalledWith(
    expect.any(Array),
    quiz,
    record,
    "lecture and attachment",
    expect.any(AbortSignal),
    expect.any(Function),
    { noWait: true },
  );
  const contexts = sends.filter((m) => m.type === "ai-state" && m.context);
  expect(contexts.map((m) => m.context.status)).toEqual(["preparing", "ready"]);
  expect(sends.find((m) => m.type === "answer")?.request).toBe("question");
});
it("does not invoke AI when lecture preparation fails, and picks a choice instead", async () => {
  mocks.prepare.mockRejectedValueOnce(new Error("Transcript missing"));
  event({ type: "progress", record });
  event({ type: "solve", id: "question", record, quiz });
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.solve).not.toHaveBeenCalled();
  const answer = sends.find((m) => m.type === "answer");
  expect(answer?.error).toBeUndefined();
  expect(answer?.solution.basis).toBe("guess");
  expect(answer?.solution.explanation).toContain("Transcript missing");
});
it("still reports a failure for a written answer", async () => {
  mocks.prepare.mockRejectedValueOnce(new Error("Transcript missing"));
  event({ type: "progress", record });
  event({
    type: "solve",
    id: "question",
    record,
    quiz: {
      ...quiz,
      questions: [{ id: "q1", text: "Write", kind: "word", options: [] }],
    },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(sends.find((m) => m.type === "answer")?.error).toBe(
    "Transcript missing",
  );
});
it("Stop aborts collection and suppresses a late result", async () => {
  let complete!: (value: unknown) => void;
  mocks.prepare.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  event({ type: "progress", record });
  event({ type: "solve", id: "question", record, quiz });
  await vi.advanceTimersByTimeAsync(0);
  const signal = mocks.prepare.mock.calls[0][2] as AbortSignal;
  event({ type: "cancel" });
  expect(signal.aborted).toBe(true);
  complete({ notes: "late", context });
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.solve).not.toHaveBeenCalled();
  expect(sends.some((m) => m.type === "answer")).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(sends.some((m) => m.type === "idle")).toBe(true);
});
it("key invalidation cancels an active request and requests a durable Stop", async () => {
  mocks.prepare.mockImplementationOnce(
    (_r, _q, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
  );
  event({ type: "progress", record });
  event({ type: "solve", id: "question", record, quiz });
  await vi.advanceTimersByTimeAsync(0);
  mocks.invalidate!("primary");
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.prepare.mock.calls[0][2].aborted).toBe(true);
  expect(sends.some((m) => m.type === "stop")).toBe(true);
  expect(mocks.solve).not.toHaveBeenCalled();
});
it("keeps local Study independent of saved external profiles and keys", async () => {
  mocks.restore.mockClear();
  mocks.settings.mockResolvedValue({
    provider: localProvider,
    studyProviders: [
      { id: "backup", label: "Cloud", provider: remote.provider },
    ],
  });
  event({ type: "progress", record });
  event({ type: "solve", id: "question", record, quiz });
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.key).not.toHaveBeenCalled();
  expect(mocks.restore).not.toHaveBeenCalled();
  expect(mocks.solve.mock.calls[0][0]).toEqual([
    expect.objectContaining({ id: "primary", provider: localProvider }),
  ]);
});
