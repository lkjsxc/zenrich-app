import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StudyAgent } from "../src/ai/agent";
import { ask, newSession, resetChat } from "../src/ai/assistant-session";
import { localProvider } from "../src/ai/local-provider";
import type { Provider } from "../src/core/schema";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const note = {
  id: "note-1",
  title: "単位",
  course: "自然",
  sourceUrl: "",
  updatedAt: 1,
  body: "序章\n質量の単位\nキログラム",
};
const http = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("fetch", http);
});
afterEach(() => {
  resetChat();
  vi.unstubAllGlobals();
  http.mockReset();
  invoke.mockReset();
});

it("uses saved response, budget and preference settings in an open conversation", async () => {
  const provider: Provider = {
    protocol: "openai",
    baseUrl: "https://example.org/v1",
    model: "test",
    maxTokens: 100,
    contextChars: 1000,
    instruction: "",
  };
  http.mockImplementation(async () =>
    Response.json({ choices: [{ message: { content: "はい" } }] }),
  );
  const send = (message: string, p: Provider) =>
    ask(message, {
      provider: p,
      model: p.model,
      notes: [],
      pinned: [],
      signal: new AbortController().signal,
      limitMinutes: 2,
    });
  await send("最初", provider);
  const changed = {
    ...provider,
    maxTokens: 4096,
    contextChars: 16000,
    instruction: "短く答えて",
  };
  const body = (i: number) => JSON.parse(http.mock.calls[i][1]!.body as string);
  const long = "あ".repeat(1500);
  await send(long, changed);
  expect(http).toHaveBeenCalledTimes(2);
  expect(body(1).max_tokens).toBe(4096);
  expect(body(1).messages[0].content).toContain("短く答えて");
  // The conversation itself goes on.
  expect(body(1).messages.slice(1)).toEqual([
    { role: "user", content: "最初" },
    { role: "assistant", content: "はい" },
    { role: "user", content: long },
  ]);
  newSession();
  await send("次", { ...changed, maxTokens: 2000 });
  expect(body(2).max_tokens).toBe(2000);
});

it("keeps a correction when the local answer is started over with a lookup", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  const done = (content: string) => ({
    state: "done",
    result: { message: { content }, finish_reason: "stop" },
  });
  const agent = new StudyAgent(localProvider);
  invoke
    .mockImplementationOnce(async () => {
      agent.steer("単位の講義に合わせて");
      return done("構成は三つに分けましょう。");
    })
    .mockResolvedValueOnce(done("その講義に合わせて書きます。"))
    .mockResolvedValueOnce({
      state: "done",
      result: {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: [
            {
              id: "a",
              function: { name: "read_material", arguments: '{"noteId":"S1"}' },
            },
          ],
        },
      },
    })
    .mockResolvedValueOnce(done("質量の単位から始めます [S1 L2]。"));
  await agent.run("レポートの構成を考えて", { notes: [note] });
  const asked = (i: number) =>
    invoke.mock.calls[i][1].params.chat.messages.map(
      (m: { content: string }) => m.content,
    );
  expect(asked(1)).toContain("単位の講義に合わせて");
  expect(asked(2)).toContain("単位の講義に合わせて");
  expect(asked(3)).toContain("単位の講義に合わせて");
});
