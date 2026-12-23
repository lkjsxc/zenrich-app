import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StudyAgent } from "../src/ai/agent";
import { summarize } from "../src/ai/summary";
import { solveQuiz } from "../src/ai/study";
import type { Protocol, Provider } from "../src/core/schema";

const provider = (protocol: Protocol): Provider => ({
  protocol,
  baseUrl: "https://example.org/v1",
  model: "test",
  maxTokens: 1200,
  contextChars: 16000,
  instruction: "",
});
const note = {
  id: "note-1",
  title: "Python入門",
  course: "情報",
  sourceUrl: "",
  updatedAt: 1,
  body: "リストを学びます。\n添字は0から始まります。",
};
const http = vi.fn<typeof fetch>();
const { signal } = new AbortController();
beforeEach(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("fetch", http);
});
afterEach(() => {
  vi.unstubAllGlobals();
  http.mockReset();
});

const text = "要点は三つあります。第一に、リストは";
const reply: Record<Protocol, (cut: boolean) => object> = {
  openai: (cut) => ({
    choices: [
      { message: { content: text }, finish_reason: cut ? "length" : "stop" },
    ],
  }),
  gemini: (cut) => ({
    candidates: [
      {
        content: { parts: [{ text }] },
        finishReason: cut ? "MAX_TOKENS" : "STOP",
      },
    ],
  }),
  anthropic: (cut) => ({
    content: [{ type: "text", text }],
    stop_reason: cut ? "max_tokens" : "end_turn",
  }),
  responses: (cut) => ({
    status: cut ? "incomplete" : "completed",
    output: [{ content: [{ type: "output_text", text }] }],
  }),
};
it.each(Object.keys(reply) as Protocol[])(
  "rejects a summary cut off at the token limit (%s)",
  async (p) => {
    http.mockResolvedValueOnce(Response.json(reply[p](false)));
    expect(await summarize(provider(p), [note], signal)).toBe(text);
    http.mockResolvedValueOnce(Response.json(reply[p](true)));
    await expect(summarize(provider(p), [note], signal)).rejects.toThrow(
      "cut off",
    );
  },
);

it("keeps slices and clock times in an answer that read no lecture", async () => {
  const text =
    "`nums[1:3]` は2番目と3番目、`m[0:2, 1:3]` は行と列です。[12:30] に再開。";
  http.mockResolvedValueOnce(
    Response.json({
      choices: [{ message: { content: text }, finish_reason: "stop" }],
    }),
  );
  const [answer] = await new StudyAgent(provider("openai")).run(
    "Pythonのスライスを教えて",
    { notes: [note] },
  );
  expect(answer).toEqual({ text, citations: [] });
});

const quiz = {
  title: "Quiz",
  statement: "Choose one.",
  questions: [
    { id: "q1", text: "2+2?", kind: "single" as const, options: ["3", "4"] },
  ],
};
const cutQuiz = (content: string) =>
  http.mockResolvedValueOnce(
    Response.json({
      choices: [{ message: { content }, finish_reason: "length" }],
    }),
  );
const solution =
  '{"certain":true,"explanation":"Sum","answers":[{"id":"q1","choices":[2],"text":""}]}';

it("uses a whole quiz answer when only the words after it were cut off", async () => {
  cutQuiz(`${solution}\nThe reason is that`);
  const answer = await solveQuiz(provider("openai"), quiz, "", signal);
  expect(answer.answers[0].choices).toEqual([2]);
});

it("says a quiz answer was cut off when the answer itself is not whole", async () => {
  cutQuiz(solution.slice(0, 60));
  await expect(solveQuiz(provider("openai"), quiz, "", signal)).rejects.toThrow(
    "cut off",
  );
});
