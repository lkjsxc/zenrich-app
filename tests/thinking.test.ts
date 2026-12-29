import { it, expect, vi, afterEach } from "vitest";
import { connect } from "../src/ai/agent/transport";
import { localProvider } from "../src/ai/local-provider";
import { decoder } from "../src/ai/agent/protocol";
import type { Provider } from "../src/core/schema";
afterEach(() => {
  vi.unstubAllGlobals();
});
it("requests a Responses summary, retries an unsupported option once and keeps thoughts separate", async () => {
  const p: Provider = {
    ...localProvider,
    baseUrl: "https://example.org/v1",
    protocol: "responses",
    model: "gpt-5",
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response("unsupported reasoning.summary", { status: 400 }),
    )
    .mockResolvedValueOnce(
      Response.json({
        output: [
          {
            type: "reasoning",
            summary: [{ type: "summary_text", text: "thinking" }],
          },
          {
            type: "message",
            content: [{ type: "output_text", text: "answer" }],
          },
        ],
      }),
    );
  vi.stubGlobal("window", {});
  vi.stubGlobal("fetch", fetch);
  const channel = connect(
    p,
    "instruction",
    new AbortController().signal,
    1000,
    true,
  );
  const emit = vi.fn();
  try {
    const reply = await channel.request(
      [{ role: "user", text: "hello" }],
      false,
      emit,
    );
    expect(JSON.parse(fetch.mock.calls[0][1].body).reasoning).toEqual({
      summary: "auto",
    });
    expect(JSON.parse(fetch.mock.calls[1][1].body).reasoning).toBeUndefined();
    expect(emit).toHaveBeenCalledWith({
      type: "thinking_delta",
      delta: "thinking",
    });
    expect(reply.text).toBe("answer");
    expect(JSON.stringify(reply.blocks)).not.toContain("thinking");
  } finally {
    channel.close();
  }
});
it("does not echo unsigned thought text into the next tool request", () => {
  const parse = decoder("openai", () => {});
  parse.frame({
    choices: [
      {
        message: {
          reasoning_content: "internal",
          tool_calls: [
            { id: "x", function: { name: "list_materials", arguments: "{}" } },
          ],
        },
      },
    ],
  });
  expect(JSON.stringify(parse.finish().blocks)).not.toContain("internal");
});
