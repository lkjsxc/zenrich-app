import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lacksJapanese, StudyAgent, type AgentEvent } from "../src/ai/agent";
import { localProvider } from "../src/ai/local-provider";
import type { Provider } from "../src/core/schema";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const p: Provider = {
  ...localProvider,
  model: "test",
  baseUrl: "https://example.org/v1",
};
const note = {
  id: "note-1",
  title: "単位",
  course: "自然",
  sourceUrl: "https://example.org/source",
  updatedAt: 1,
  body: "序章\r\n質量の単位\nキログラム",
};
const library = { notes: [note] };
const http = vi.fn<typeof fetch>();
const events: AgentEvent[] = [];
const onEvent = (event: AgentEvent) => events.push(event);
const types = () => events.map((e) => e.type);
const body = (i: number) => JSON.parse(http.mock.calls[i][1]!.body as string);
beforeEach(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("fetch", http);
});
afterEach(() => {
  vi.unstubAllGlobals();
  events.length = 0;
  http.mockReset();
  invoke.mockReset();
});

function sse(...frames: unknown[]) {
  const bytes = new TextEncoder().encode(
    ": keepalive\r\n\r\n" +
      frames
        .map(
          (f) =>
            "data: " +
            (typeof f === "string" ? f : JSON.stringify(f)) +
            "\r\n\r\n",
        )
        .join(""),
  );
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7)
          controller.enqueue(bytes.slice(i, i + 7));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}
function delta(d: unknown, finish_reason: string | null = null) {
  return { choices: [{ delta: d, finish_reason }] };
}
function call(name: string, args: unknown = {}, id = name) {
  const json = JSON.stringify(args);
  return sse(
    delta({
      tool_calls: [
        { id, index: 0, function: { name, arguments: json.slice(0, 1) } },
      ],
    }),
    delta(
      { tool_calls: [{ index: 0, function: { arguments: json.slice(1) } }] },
      "tool_calls",
    ),
    "[DONE]",
  );
}
function answer(text: string) {
  return sse(delta({ content: text }, "stop"), "[DONE]");
}
function reply(...responses: Response[]) {
  for (const r of responses) http.mockResolvedValueOnce(r);
}

describe("model-driven study session", () => {
  it("streams fragmented OpenAI calls, exact lines and verified evidence across three tool rounds", async () => {
    const agent = new StudyAgent(p);
    reply(
      call("list_materials"),
      call("search_materials", { query: "質量" }),
      call("read_material", { noteId: note.id, startLine: 2, endLine: 3 }),
      sse(
        delta({ reasoning_content: "思考" }),
        delta({ content: "質量" }),
        delta({ content: " [S1 L2-L3] [S1 L1]" }, "stop"),
        "[DONE]",
      ),
    );
    const [result] = await agent.run("単位は？", library, { onEvent });
    expect(types()).toEqual([
      "turn_start",
      "tool_start",
      "tool_end",
      "tool_start",
      "tool_end",
      "tool_start",
      "tool_end",
      "thinking_delta",
      "text_delta",
      "text_delta",
      "citations_update",
      "turn_end",
    ]);
    expect(result.text).toBe("質量 [S1 L2-L3] [S1 L1]");
    expect(result.citations[0]).toMatchObject({
      verified: true,
      excerpt: "質量の単位\nキログラム",
    });
    expect(result.citations[1].verified).toBe(false);
    expect(body(0).tools).toHaveLength(4);
    expect(body(0).stream).toBe(true);
    expect(body(1).messages.at(-1)).toMatchObject({
      role: "tool",
      tool_call_id: "list_materials",
      content: expect.stringContaining('"ref":"S1"'),
    });
    expect(body(2).messages.at(-1).content).toContain("L2: 質量");
    expect(body(3).messages.at(-1).content).toContain("L3: キログラム");
    expect(agent.messages).toEqual([
      { role: "user", text: "単位は？" },
      { role: "assistant", text: result.text },
    ]);
    expect(JSON.stringify(body(3))).not.toContain(note.sourceUrl);
  });

  it("steers after a tool, drains follow-ups in order and compacts only finished history", async () => {
    const agent = new StudyAgent(p);
    reply(call("list_materials"), answer("a"), answer("b"), answer("c"));
    const answers = await agent.run("first", library, {
      onEvent(event) {
        if (event.type === "tool_start") {
          expect(agent.followUp("second")).toBe(true);
          expect(agent.followUp("third")).toBe(true);
          expect(agent.steer("short")).toBe(true);
        }
      },
    });
    expect(answers.map((a) => a.text)).toEqual(["a", "b", "c"]);
    expect(body(1).messages.at(-1)).toEqual({ role: "user", content: "short" });
    expect(body(2).messages.slice(-2)).toEqual([
      { role: "assistant", content: "a" },
      { role: "user", content: "second" },
    ]);
    expect(agent.followUp("idle")).toBe(false);
    agent.compact(6);
    expect(agent.messages.map((m) => m.text)).toEqual(["third", "c"]);
    agent.reset();
    expect(agent.messages).toEqual([]);
  });

  it("keeps source labels stable when note order changes and reloads new lines", async () => {
    const agent = new StudyAgent(p);
    const other = { ...note, id: "other" };
    reply(answer("[S1 L2]"), answer("[S1 L2]"));
    await agent.run("a", { notes: [note, other], pinned: [note.id] });
    const [second] = await agent.run("b", {
      notes: [other, { ...note, body: "1\nchanged" }],
      pinned: [note.id],
    });
    expect(second.citations[0]).toMatchObject({
      verified: true,
      excerpt: "changed",
      noteId: note.id,
    });
  });

  it("stops duplicate tool executions and requires a final answer", async () => {
    reply(
      call("list_materials"),
      call("list_materials", {}, "again"),
      answer("done"),
    );
    await new StudyAgent(p).run("ask", library, { onEvent });
    expect(body(2).tools).toBeUndefined();
    expect(body(2).messages.at(-1).content).toBe("duplicate_call");
  });
  it("enforces six external rounds and fails closed on extra calls", async () => {
    reply(
      ...Array.from({ length: 7 }, (_, offset) =>
        call("list_materials", { offset }, String(offset)),
      ),
    );
    const agent = new StudyAgent(p);
    await expect(agent.run("ask", library, { onEvent })).rejects.toThrow(
      "tool_limit",
    );
    expect(body(6).tools).toBeUndefined();
    expect(types().filter((t) => t === "tool_end")).toHaveLength(6);
    expect(types().at(-1)).toBe("error");
    expect(agent.messages).toEqual([]);
  });
  it("tells the model that a long first line was cut and where the file goes on", async () => {
    const file = {
      ...note,
      id: "file",
      title: "memo.txt",
      // The emoji takes two code units; one of the two bodies is cut inside one.
      body: "あ" + "😀".repeat(3000) + "\n締切は1月20日",
    };
    for (const text of [file.body, file.body.slice(1)]) {
      http.mockReset();
      reply(answer("ok"));
      await new StudyAgent({ ...p, contextChars: 16000 }).run("締切は？", {
        notes: [{ ...file, body: text }],
        attached: ["file"],
      });
      const sent: string = body(0).messages.at(-1).content;
      expect(sent).toContain("Only the start of L1 is shown.");
      expect(sent).toContain("To continue, read from startLine 2.");
      expect(sent).not.toMatch(/\p{Surrogate}/u);
    }
  });

  it("rejects over-budget questions before dispatch", async () => {
    await expect(
      new StudyAgent({ ...p, contextChars: 4 }).run("hello", library),
    ).rejects.toThrow("context_limit");
    expect(http).not.toHaveBeenCalled();
  });
  it("preserves free-only routing for every request", async () => {
    reply(call("list_materials"), answer("ok"));
    await new StudyAgent({
      ...p,
      freeOnly: true,
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openrouter/free",
    }).run("ask", library);
    for (let i = 0; i < 2; i++)
      expect(body(i).provider).toEqual({
        max_price: { prompt: 0, completion: 0 },
        allow_fallbacks: false,
      });
  });
});

describe("stream failures and cancellation", () => {
  it("aborts a blocked network read and discards the partial turn", async () => {
    const stop = new AbortController();
    const cancelled = vi.fn();
    reply(
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(
              new TextEncoder().encode(
                "data: " + JSON.stringify(delta({ content: "a" })) + "\n\n",
              ),
            );
          },
          cancel: cancelled,
        }),
      ),
    );
    const agent = new StudyAgent(p);
    await expect(
      agent.run("a", library, {
        signal: stop.signal,
        onEvent(e) {
          onEvent(e);
          if (e.type === "text_delta") queueMicrotask(() => stop.abort());
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toHaveBeenCalled();
    expect(types()).toEqual(["turn_start", "text_delta", "aborted"]);
    expect(agent.messages).toEqual([]);
    expect(agent.busy).toBe(false);
  });
  it("cancels a long running search between scan windows", async () => {
    const agent = new StudyAgent(p);
    reply(call("search_materials", { query: "質量" }));
    await expect(
      agent.run(
        "a",
        { notes: [{ ...note, body: "x".repeat(500_000) }] },
        {
          onEvent(e) {
            onEvent(e);
            if (e.type === "tool_start") setTimeout(() => agent.abort(), 0);
          },
        },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(types()).toEqual(["turn_start", "tool_start", "aborted"]);
    expect(http).toHaveBeenCalledTimes(1);
  });
  it("retries a rejected streaming option once and handles a JSON response", async () => {
    reply(
      new Response("stream unsupported", { status: 400 }),
      Response.json({ choices: [{ message: { content: "ok" } }] }),
    );
    const [a] = await new StudyAgent(p).run("ask", library);
    expect(a.text).toBe("ok");
    expect(body(0).stream).toBe(true);
    expect(body(1).stream).toBe(false);
  });
  it("keeps fallback evidence when steering the same answer", async () => {
    const agent = new StudyAgent(p);
    reply(
      new Response("tools not supported", { status: 422 }),
      answer("draft"),
      answer("[S1:2]"),
    );
    const [a] = await agent.run("質量", library, {
      onEvent(event) {
        if (event.type === "text_delta" && event.step === 0)
          agent.steer("cite");
      },
    });
    expect(body(2).messages[1].content).toContain("L2: 質量");
    expect(body(2).messages.at(-1).content).toBe("cite");
    expect(a.citations[0].verified).toBe(true);
  });
  it("replaces rejected tools with bounded initial evidence on the same endpoint", async () => {
    reply(
      new Response("tools not supported", { status: 422 }),
      answer("[S1:2]"),
    );
    const [a] = await new StudyAgent(p).run("質量", library);
    expect(body(1).tools).toBeUndefined();
    expect(body(1).messages.at(-1).content).toContain("L2: 質量");
    expect(a.citations[0].verified).toBe(true);
    expect(http.mock.calls[0][0]).toEqual(http.mock.calls[1][0]);
  });
  it.each([429, 503, 401])("does not retry HTTP %i", async (status) => {
    reply(new Response("stream", { status }));
    await expect(new StudyAgent(p).run("a", library)).rejects.toMatchObject({
      status,
    });
    expect(http).toHaveBeenCalledTimes(1);
  });
  it("rejects truncated streams without committing or silently retrying", async () => {
    reply(sse(delta({ content: "oops" })));
    const agent = new StudyAgent(p);
    await expect(agent.run("a", library)).rejects.toThrow("incomplete");
    expect(agent.messages).toEqual([]);
    expect(http).toHaveBeenCalledTimes(1);
  });
});

describe("Pi tool validation", () => {
  it("normalizes string line numbers before the typed executor sees them", async () => {
    reply(
      call("read_material", { noteId: note.id, startLine: "2", endLine: "2" }),
      answer("[S1 L2]"),
    );
    const [a] = await new StudyAgent(p).run("a", library);
    expect(body(1).messages.at(-1).content).toContain("L2: 質量");
    expect(body(1).messages.at(-1).content).not.toContain("L3:");
    expect(a.citations[0].verified).toBe(true);
  });
  it("bounds Pi validation errors without echoing model arguments", async () => {
    reply(call("read_material", { startLine: 0 }), answer("ok"));
    await new StudyAgent(p).run("a", library, { onEvent });
    expect(body(1).tools).toBeUndefined();
    expect(body(1).messages.at(-1).content).toBe("invalid_tool_call");
    expect(events.find((e) => e.type === "tool_end")?.result.error).toBe(
      "invalid_tool_call",
    );
  });
});

describe("compatible endpoints", () => {
  it("accepts the DONE sentinel when no choice includes a finish reason", async () => {
    reply(sse(delta({ content: "ok" }), "[DONE]"));
    expect((await new StudyAgent(p).run("a", library))[0].text).toBe("ok");
  });
  it("can negotiate a bodyless streaming rejection", async () => {
    reply(
      new Response(null, { status: 406 }),
      Response.json({ choices: [{ message: { content: "ok" } }] }),
    );
    await new StudyAgent(p).run("a", library);
    expect(body(1).stream).toBe(false);
  });
  it("keeps parallel calls paired with their original result ids", async () => {
    reply(
      sse(
        delta(
          {
            tool_calls: [
              {
                index: 1,
                id: "search",
                function: {
                  name: "search_materials",
                  arguments: '{"query":"質量"}',
                },
              },
              {
                index: 0,
                id: "list",
                function: { name: "list_materials", arguments: "{}" },
              },
            ],
          },
          "tool_calls",
        ),
      ),
      answer("ok"),
    );
    await new StudyAgent(p).run("a", library);
    expect(body(1).messages.slice(-2)).toMatchObject([
      { tool_call_id: "list", content: expect.stringContaining("lineCount") },
      { tool_call_id: "search", content: expect.stringContaining("L2: 質量") },
    ]);
  });
});

describe("provider-specific tool replay", () => {
  it("retains Anthropic thinking signatures and joins partial tool JSON", async () => {
    const start = (index: number, content_block: unknown) => ({
      type: "content_block_start",
      index,
      content_block,
    });
    const update = (index: number, delta: unknown) => ({
      type: "content_block_delta",
      index,
      delta,
    });
    const stop = { type: "message_stop" };
    reply(
      sse(
        start(0, { type: "thinking", thinking: "" }),
        update(0, { type: "thinking_delta", thinking: "h" }),
        update(0, { type: "signature_delta", signature: "opaque" }),
        start(1, {
          type: "tool_use",
          id: "t",
          name: "read_material",
          input: {},
        }),
        update(1, { type: "input_json_delta", partial_json: '{"noteId":' }),
        update(1, { type: "input_json_delta", partial_json: '"note-1"}' }),
        stop,
      ),
      sse(
        start(0, { type: "text", text: "" }),
        update(0, { type: "text_delta", text: "[S1 L2]" }),
        stop,
      ),
    );
    const [a] = await new StudyAgent({ ...p, protocol: "anthropic" }).run(
      "a",
      library,
      { onEvent },
    );
    expect(a.citations[0].verified).toBe(true);
    expect(types()).toContain("thinking_delta");
    expect(body(0).tools[0].input_schema.type).toBe("object");
    expect(body(1).messages[1].content).toMatchObject([
      { thinking: "h", signature: "opaque" },
      { input: { noteId: "note-1" } },
    ]);
    expect(body(1).messages[2].content[0]).toMatchObject({
      type: "tool_result",
      tool_use_id: "t",
      content: expect.stringContaining("L2:"),
    });
  });
  it("preserves Gemini signed function parts and separates thought deltas", async () => {
    const part = {
      functionCall: {
        name: "read_material",
        args: { noteId: note.id },
        id: "g",
      },
      thoughtSignature: "opaque",
    };
    const chunk = (parts: unknown[], finishReason?: string) => ({
      candidates: [{ content: { role: "model", parts }, finishReason }],
    });
    reply(
      sse(chunk([{ thought: true, text: "think" }]), chunk([part], "STOP")),
      sse(chunk([{ text: "質量" }]), chunk([{ text: "[S1:2]" }], "STOP")),
    );
    const [a] = await new StudyAgent({ ...p, protocol: "gemini" }).run(
      "a",
      library,
      { onEvent },
    );
    expect(http.mock.calls[0][0]).toBe(
      "https://example.org/v1/models/test:streamGenerateContent?alt=sse",
    );
    expect(body(0).tools[0].functionDeclarations).toHaveLength(4);
    expect(body(0).generationConfig.thinkingConfig.includeThoughts).toBe(true);
    expect(body(1).contents[1].parts).toEqual([part]);
    expect(body(1).contents[2].parts[0].functionResponse).toMatchObject({
      name: "read_material",
      id: "g",
      response: { result: expect.stringContaining("L2:") },
    });
    expect(a.text).toBe("質量[S1:2]");
    expect(a.citations[0].verified).toBe(true);
    expect(types()).toContain("thinking_delta");
  });
  it("uses the Gemini nonstreaming endpoint on a rejected streaming route", async () => {
    reply(
      new Response("missing", { status: 404 }),
      Response.json({ candidates: [{ content: { parts: [{ text: "OK" }] } }] }),
    );
    await new StudyAgent({ ...p, protocol: "gemini" }).run("a", library);
    expect(http.mock.calls[1][0]).toMatch(/:generateContent$/);
  });
  it("round-trips Responses output items and function_call_output without provider storage", async () => {
    const fn = {
      id: "fc",
      type: "function_call",
      call_id: "r",
      name: "list_materials",
      arguments: "{}",
    };
    const reason = {
      type: "reasoning",
      encrypted_content: "opaque",
      summary: [],
    };
    const done = (output: unknown[]) => ({
      type: "response.completed",
      response: { status: "completed", output },
    });
    reply(
      sse(
        { type: "response.reasoning_summary_text.delta", delta: "h" },
        { type: "response.output_item.done", item: fn },
        done([reason, fn]),
      ),
      sse(
        { type: "response.output_text.delta", delta: "ok" },
        done([
          { type: "message", content: [{ type: "output_text", text: "ok" }] },
        ]),
      ),
    );
    const [a] = await new StudyAgent({ ...p, protocol: "responses" }).run(
      "a",
      library,
      { onEvent },
    );
    expect(a.text).toBe("ok");
    expect(types().filter((t) => t === "text_delta")).toHaveLength(1);
    expect(types()).toContain("thinking_delta");
    expect(body(1).store).toBe(false);
    expect(body(1).input.slice(1)).toEqual([
      reason,
      fn,
      {
        type: "function_call_output",
        call_id: "r",
        output: expect.stringContaining('"ref":"S1"'),
      },
    ]);
  });
});

describe("a lecture question to an outside model", () => {
  const about = "講義の要点を教えて";
  it.each([
    ["openai", { tool_choice: "required" }],
    ["responses", { tool_choice: "required" }],
    ["anthropic", { tool_choice: { type: "any" } }],
    ["gemini", { toolConfig: { functionCallingConfig: { mode: "ANY" } } }],
  ] as const)("has to start with a lookup (%s)", async (protocol, demand) => {
    const agent = new StudyAgent({ ...p, protocol });
    reply(new Response("{}", { status: 401 }));
    await expect(agent.run(about, library)).rejects.toThrow();
    expect(body(0)).toMatchObject(demand);
    reply(new Response("{}", { status: 401 }));
    await expect(agent.run("おはよう", library)).rejects.toThrow();
    for (const key of Object.keys(demand))
      expect(body(1)).not.toHaveProperty(key);
  });
  it("is free again after the lookup", async () => {
    reply(
      call("read_material", { noteId: "S1" }),
      answer("質量の単位 [S1 L2]"),
    );
    const [a] = await new StudyAgent(p).run(about, library);
    expect(a.citations[0].verified).toBe(true);
    expect(body(1)).not.toHaveProperty("tool_choice");
  });
  it("is asked again without the demand when the service refuses it", async () => {
    reply(
      new Response('{"error":"tool_choice required is not supported"}', {
        status: 400,
      }),
      call("read_material", { noteId: "S1" }),
      answer("質量の単位 [S1 L2]"),
    );
    const [a] = await new StudyAgent(p).run(about, library);
    expect(body(1)).not.toHaveProperty("tool_choice");
    expect(body(1).tools).toHaveLength(4);
    expect(a.citations[0].verified).toBe(true);
  });
});

describe("bundled helper", () => {
  beforeEach(() => vi.stubGlobal("window", { __TAURI_INTERNALS__: {} }));
  const done = (content: string) => ({
    state: "done",
    result: { message: { content }, finish_reason: "stop" },
  });
  const fn = (id: string, name: string, args: object) => ({
    state: "done",
    result: {
      finish_reason: "tool_calls",
      message: {
        content: null,
        tool_calls: [
          { id, function: { name, arguments: JSON.stringify(args) } },
        ],
      },
    },
  });
  const request = (i: number) => invoke.mock.calls[i][1].params;
  it("lists the pages in the instruction and leaves lookups to the model, then streams each snapshot once", async () => {
    invoke
      .mockResolvedValueOnce(fn("a", "read_material", { noteId: "S1" }))
      .mockResolvedValueOnce({ state: "running" })
      .mockResolvedValueOnce({
        state: "running",
        partial: { content: "序", reasoning_content: "h" },
      })
      .mockResolvedValueOnce(done("序章 [S1 L1]"));
    const [a] = await new StudyAgent(localProvider).run(
      "質量",
      { ...library, focus: { label: "講義", noteIds: [note.id] } },
      { onEvent },
    );
    const { chat, system, maxTokens } = request(0);
    expect(chat.tools).toHaveLength(4);
    expect(chat.tool_choice).toBe("auto");
    expect(system).toContain("S1 | 自然 | 単位 | open now");
    expect(system).toContain('The student has "講義" open.');
    // The page itself is read by the model's own call, not sent on a guess.
    expect(chat.messages[0].content).not.toContain("L2: 質量");
    expect(request(1).chat.messages.at(-1).content).toContain("L2: 質量");
    expect(system).toContain("Start with the direct answer");
    expect(system).not.toContain("one sentence");
    expect(maxTokens).toBeGreaterThan(localProvider.maxTokens);
    expect(
      events.filter((e) => e.type === "text_delta").map((e) => e.delta),
    ).toEqual(["序", "章 [S1 L1]"]);
    expect(a.citations[0].verified).toBe(true);
    expect(types()).toContain("thinking_delta");
    // The student's view gets the page's id, whatever the model called it.
    expect(
      events
        .filter((e) => e.type === "tool_start" || e.type === "tool_end")
        .filter((e) => !e.automatic)
        .map((e) => e.call.args),
    ).toEqual([{ noteId: note.id }, { noteId: note.id }]);
    expect(http).not.toHaveBeenCalled();
  });
  it("must read on when a whole page did not fit, but not for a part of it", async () => {
    const body = Array.from(
      { length: 200 },
      (_, i) => `${i + 1}行目 ` + "あ".repeat(40),
    ).join("\n");
    const long = { notes: [{ ...note, body }] };
    invoke
      .mockResolvedValueOnce(fn("a", "read_material", { noteId: "S1" }))
      .mockImplementationOnce(async (_, { params }) => {
        const shown = params.chat.messages.at(-1).content as string;
        const [, next] = /startLine (\d+)/.exec(shown)!;
        return fn("b", "read_material", { noteId: "S1", startLine: +next });
      })
      .mockResolvedValueOnce(done("[S1 L200]"));
    const [a] = await new StudyAgent(localProvider).run("要約", long);
    expect([0, 1, 2].map((i) => request(i).chat.tool_choice)).toEqual([
      "auto",
      "required",
      "auto",
    ]);
    expect(a.citations[0].verified).toBe(true);
    invoke.mockReset();
    invoke
      .mockResolvedValueOnce(
        fn("a", "read_material", { noteId: "S1", startLine: 20 }),
      )
      .mockResolvedValueOnce(done("[S1 L30]"));
    await new StudyAgent(localProvider).run("20行目", long);
    expect(request(1).chat.tool_choice).toBe("auto");
  });
  it("must read on in an added file that did not fit", async () => {
    const body = Array.from(
      { length: 400 },
      (_, i) => `${i + 1}行目 ` + "あ".repeat(40),
    ).join("\n");
    const file = { ...note, id: "file", title: "長い.txt", course: "", body };
    invoke
      .mockImplementationOnce(async (_, { params }) => {
        const shown = params.chat.messages.at(-1).content as string;
        const [, next] = /startLine (\d+)/.exec(shown)!;
        return fn("a", "read_material", { noteId: "S2", startLine: +next });
      })
      .mockResolvedValue(done("要約です。"));
    await new StudyAgent(localProvider).run("要約して", {
      notes: [note, file],
      attached: ["file"],
    });
    expect(request(0).chat.tool_choice).toBe("required");
    invoke.mockReset();
    invoke.mockResolvedValue(done("要約です。"));
    await new StudyAgent(localProvider).run("要約して", {
      notes: [note, { ...file, body: "短い" }],
      attached: ["file"],
    });
    expect(request(0).chat.tool_choice).toBe("auto");
  });
  it("reads on through long paragraphs, and through each of two files", async () => {
    const paragraphs = (n: number, size: number) =>
      Array.from({ length: n }, (_, i) => `${i + 1} ` + "あ".repeat(size));
    const page = (id: string, lines: string[]) => ({
      ...note,
      id,
      title: id,
      course: "",
      body: lines.join("\n"),
    });
    /** Reads on wherever a result says so, as the prompt asks. */
    const follow = async (files: (typeof note)[]) => {
      invoke.mockReset();
      invoke.mockImplementation(async (_, { params }) => {
        if (params.chat.tool_choice !== "required") return done("要約です。");
        const open = events.filter((e) => e.type === "tool_end");
        const next = files
          .map((f, i) => {
            const last = open
              .filter((e) => e.result.ranges[0]?.noteId === f.id)
              .at(-1)!.result;
            return { ref: `S${i + 1}`, from: last.ranges[0].endLine + 1, last };
          })
          .find(
            ({ last, from }, i) =>
              last.truncated && from <= files[i].body.split("\n").length,
          )!;
        return fn("c" + invoke.mock.calls.length, "read_material", {
          noteId: next.ref,
          startLine: next.from,
        });
      });
      events.length = 0;
      await new StudyAgent(localProvider).run(
        "要約して",
        { notes: files, attached: files.map((f) => f.id) },
        { onEvent },
      );
      return files.map((f) =>
        Math.max(
          ...events.flatMap((e) =>
            e.type === "tool_end"
              ? e.result.ranges
                  .filter((r) => r.noteId === f.id)
                  .map((r) => r.endLine)
              : [],
          ),
        ),
      );
    };
    expect(await follow([page("a", paragraphs(16, 500))])).toEqual([16]);
    expect(
      await follow([
        page("a", paragraphs(100, 40)),
        page("b", paragraphs(100, 40)),
      ]),
    ).toEqual([100, 100]);
  });
  it("needs no lookup for a question about an earlier file it has whole", async () => {
    invoke.mockResolvedValueOnce(done("金曜日までに出します。"));
    await new StudyAgent(localProvider).run("締切について説明して", {
      notes: [
        { ...note, id: "file", body: "締切は金曜\n締切後は不可\n締切厳守" },
      ],
      earlier: ["file"],
    });
    expect(request(0).chat.tool_choice).toBe("auto");
  });
  it("still looks a lecture up while a file from an earlier message is there", async () => {
    const file = {
      ...note,
      id: "file",
      title: "課題.txt",
      course: "",
      body: "提出\n締切は金曜",
    };
    const both = { notes: [note, file], earlier: ["file"] };
    invoke
      .mockResolvedValueOnce(done("単位はメートル [S1 L2]。"))
      .mockResolvedValueOnce(fn("a", "read_material", { noteId: "S1" }))
      .mockResolvedValueOnce(done("質量の単位 [S1 L2]"));
    const [a] = await new StudyAgent(localProvider).run("単位は？", both);
    expect(request(1).chat.tool_choice).toBe("required");
    expect(a.citations[0].verified).toBe(true);
    // An answer from the file itself stands, with its citation checked.
    invoke.mockReset();
    invoke.mockResolvedValueOnce(done("この資料では締切は金曜です [S2 L2]。"));
    const [b] = await new StudyAgent(localProvider).run("いつまで？", both);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(b.citations[0].verified).toBe(true);
    invoke.mockResolvedValueOnce(done("この資料では締切は金曜です。"));
    await new StudyAgent(localProvider).run("いつまで？", both);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it("reads four pinned pages also when files were added before", async () => {
    const page = (id: string) => ({ ...note, id, title: id });
    const pinned = ["p1", "p2", "p3", "p4"];
    invoke.mockResolvedValueOnce(done("はい。"));
    await new StudyAgent(localProvider).run(
      "こんにちは",
      {
        notes: ["f1", "f2", ...pinned].map(page),
        earlier: ["f1", "f2"],
        pinned,
      },
      { onEvent },
    );
    expect(
      events
        .filter((e) => e.type === "tool_start")
        .map((e) => (e.call.args as { noteId: string }).noteId),
    ).toEqual(["f1", "f2", ...pinned]);
  });
  it("answers small talk itself and remembers it, with nothing looked up", async () => {
    const agent = new StudyAgent(localProvider);
    invoke
      .mockResolvedValueOnce(done("お疲れさま！"))
      .mockResolvedValueOnce(done("カフェですね。"));
    await agent.run("バイトで疲れた", library, { onEvent });
    const [a] = await agent.run("どこか覚えてる？", library, { onEvent });
    expect(a).toEqual({ text: "カフェですね。", citations: [] });
    expect(types()).not.toContain("tool_start");
    expect(request(1).chat.messages.slice(0, 2)).toEqual([
      { role: "user", content: "バイトで疲れた" },
      { role: "assistant", content: "お疲れさま！" },
    ]);
    // The same start of the prompt, so the server need not read it again.
    expect(request(1).system).toBe(request(0).system);
  });
  it("starts over with a lookup when a reply cites lines nobody read", async () => {
    invoke
      .mockResolvedValueOnce(done("単位はメートル [S1 L2]。"))
      .mockResolvedValueOnce(fn("a", "read_material", { noteId: "S1" }))
      .mockResolvedValueOnce(done("質量の単位 [S1 L2]"));
    const agent = new StudyAgent(localProvider);
    const [a] = await agent.run("単位は？", library, { onEvent });
    expect([0, 1, 2].map((i) => request(i).chat.tool_choice)).toEqual([
      "auto",
      "required",
      "auto",
    ]);
    expect(a.text).toBe("質量の単位 [S1 L2]");
    expect(a.citations[0].verified).toBe(true);
    const steps = events.filter((e) => e.type === "text_delta");
    expect(steps.at(-1)!.step).toBeGreaterThan(steps[0].step);
    // A follow-up may cite what was read before, until the page changes.
    invoke.mockResolvedValueOnce(done("質量の単位 [S1 L2]"));
    const [b] = await agent.run("もう一度", library);
    expect(b.citations[0].verified).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(4);
  });
  it("looks up first when the message asks about a lecture", async () => {
    invoke
      .mockResolvedValueOnce(fn("a", "read_material", { noteId: "S1" }))
      .mockResolvedValueOnce(done("質量の単位 [S1 L2]"));
    await new StudyAgent(localProvider).run("講義の要点を教えて", library);
    expect(request(0).chat.tool_choice).toBe("required");
  });
  it("asks for one question alone behind the lines of a one-by-one quiz", async () => {
    invoke
      .mockResolvedValueOnce(fn("a", "read_material", { noteId: "S1" }))
      .mockResolvedValueOnce(done("質量の単位は何ですか？"));
    await new StudyAgent(localProvider).run(
      "講義から一問ずつクイズを出して",
      library,
    );
    const shown = request(1).chat.messages.at(-1).content;
    expect(shown).toContain("Do not say the answer");
    expect(shown).not.toContain("be complete");
  });
  it("looks up instead of asking which lecture, and never shows a short ref", async () => {
    invoke
      .mockResolvedValueOnce(done("どの講義ですか？S1があります。"))
      .mockResolvedValueOnce(fn("a", "read_material", { noteId: "S1" }))
      .mockResolvedValueOnce(done("S1では質量を扱います [S1 L2]。"));
    const [a] = await new StudyAgent(localProvider).run(
      "ノートからクイズを出して",
      library,
    );
    expect(request(1).chat.tool_choice).toBe("required");
    expect(a.text).toBe("「単位」では質量を扱います [S1 L2]。");
    expect(request(2).chat.messages.at(-1).content).toContain(
      "Put the lines after every sentence",
    );
    // Complaining about a lecture is not a question about it.
    invoke.mockResolvedValueOnce(done("長い講義は疲れますよね。"));
    const [b] = await new StudyAgent(localProvider).run(
      "講義が長くて疲れた",
      library,
    );
    expect(b.text).toBe("長い講義は疲れますよね。");
    expect(invoke).toHaveBeenCalledTimes(4);
  });
  it("shows no citation when nothing was read", async () => {
    vi.stubGlobal("window", {});
    reply(answer("メートルです [S1 L2]。詳しくは [S9]。"));
    const [a] = await new StudyAgent(p).run("単位は？", library);
    expect(a).toEqual({ text: "メートルです。詳しくは。", citations: [] });
    // A service is told how many pages there are, not what they are called.
    const system = body(0).messages[0].content;
    expect(system).toContain("library has 1 page.");
    expect(system).not.toContain(note.title);
  });
  it("lets a repeated lookup recover and answers after the last round", async () => {
    invoke
      .mockResolvedValueOnce(fn("b", "search_materials", { query: "質量" }))
      .mockResolvedValueOnce(fn("a", "search_materials", { query: "質量" }))
      .mockResolvedValueOnce(fn("c", "read_material", { noteId: "S1" }))
      .mockResolvedValueOnce(fn("d", "read_material", { noteId: "S1" }))
      .mockResolvedValueOnce(
        fn("e", "read_material", { noteId: "S1", startLine: 3 }),
      )
      .mockResolvedValueOnce(done("[S1 L3]"));
    const [a] = await new StudyAgent(localProvider).run("a", library);
    expect(request(2).chat.messages.at(-1).content).toContain(
      "You already have this result",
    );
    expect(invoke).toHaveBeenCalledTimes(6);
    expect(a.citations[0].verified).toBe(true);
    expect(http).not.toHaveBeenCalled();
  });
  it("asks once more for Japanese when a Japanese question got none", async () => {
    const english = "Mass is the amount of matter in a body [S1 L2].";
    const read = fn("a", "read_material", { noteId: "S1" });
    const ask = async (q: string, ...replies: object[]) => {
      invoke.mockReset();
      events.length = 0;
      invoke.mockResolvedValueOnce(read);
      for (const reply of replies) invoke.mockResolvedValueOnce(reply);
      const [a] = await new StudyAgent(localProvider).run(q, library, {
        onEvent,
      });
      return a;
    };
    const a = await ask(
      "質量とは？",
      done(english),
      done("質量は物質の量です [S1 L2]。"),
    );
    expect(a.text).toBe("質量は物質の量です [S1 L2]。");
    expect(a.citations[0].verified).toBe(true);
    const { messages, tool_choice } = request(2).chat;
    expect(tool_choice).toBe("none");
    expect(messages.at(-2)).toEqual({ role: "assistant", content: english });
    expect(messages.at(-1).content).toContain("日本語で");
    // The second answer replaces the first on screen.
    const steps = events.filter((e) => e.type === "text_delta");
    expect(steps.at(-1)!.step).toBeGreaterThan(steps[0].step);
    // Asked once only, and a failed second try keeps the first answer.
    expect((await ask("質量とは？", done(english), done(english))).text).toBe(
      english,
    );
    expect(invoke).toHaveBeenCalledTimes(3);
    const failed = { state: "error", error: "Local inference failed." };
    expect((await ask("質量とは？", done(english), failed)).text).toBe(english);
    expect((await ask("What is mass?", done(english))).text).toBe(english);
  });
  it("knows which answers lack Japanese", () => {
    const english = "It picks up moisture over the warm sea [S4 L5].";
    expect(lacksJapanese("なぜ雪が多い？", english)).toBe(true);
    expect(lacksJapanese("なぜ？", english + " It is 「交絡因子」.")).toBe(
      true,
    );
    for (const [q, a] of [
      ["式は？", "E = mc^2 [S1 L2]"],
      ["だれ？", "John von Neumann"],
      ["違いは？", "DNA と RNA は糖が違います。"],
      ["英語で説明して", english],
      ["コードは？", "```\nfor item in list of all names\n```"],
      ["What is snow?", english],
      ["什么是雪?", english],
    ])
      expect(lacksJapanese(q, a), q).toBe(false);
  });
  it("cancels the active job when aborted mid-stream without a cloud retry", async () => {
    const agent = new StudyAgent(localProvider);
    invoke
      .mockResolvedValueOnce({ state: "running", partial: { content: "a" } })
      .mockResolvedValueOnce({});
    await expect(
      agent.run("a", library, {
        onEvent(e) {
          if (e.type === "text_delta") agent.abort();
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(invoke.mock.calls[1][1]).toEqual({
      method: "cancel",
      params: { job: invoke.mock.calls[0][1].params.job },
    });
    expect(http).not.toHaveBeenCalled();
  });
});
