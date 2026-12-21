import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { localProvider } from "../src/ai/local-provider";

it("runs a bundled Pi tool round without Node globals or runtime code generation", async () => {
  const bundle = await build({
    entryPoints: ["src/ai/agent/index.ts"],
    platform: "browser",
    target: "es2022",
    format: "iife",
    globalName: "AgentProbe",
    minify: true,
    bundle: true,
    write: false,
    metafile: true,
  });
  for (const output of Object.values(bundle.metafile.outputs))
    expect(output.imports).toEqual([]);
  let calls = 0;
  const sandbox = {
    window: {},
    setTimeout,
    clearTimeout,
    structuredClone,
    TextDecoder,
    TextEncoder,
    crypto,
    URL,
    performance,
    AbortSignal,
    AbortController,
    Headers,
    Response,
    ReadableStream,
    fetch: async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      const message =
        calls++ === 0
          ? {
              tool_calls: [
                {
                  id: "1",
                  function: {
                    name: "read_material",
                    arguments: JSON.stringify({ noteId: "a", startLine: 2 }),
                  },
                },
              ],
            }
          : { content: "答 [S1 L2]" };
      if (calls === 2) expect(body.messages.at(-1).content).toContain("L2: 二");
      return Response.json({ choices: [{ message, finish_reason: "stop" }] });
    },
  };
  const { StudyAgent } = runInNewContext(
    bundle.outputFiles[0].text + "\n;AgentProbe",
    sandbox,
    { contextCodeGeneration: { strings: false, wasm: false } },
  ) as typeof import("../src/ai/agent");
  const agent = new StudyAgent({
    ...localProvider,
    baseUrl: "https://example.invalid/v1",
    model: "test",
  });
  const [answer] = await agent.run("x", {
    notes: [
      {
        id: "a",
        title: "t",
        course: "c",
        body: "一\r\n二",
        sourceUrl: "",
        updatedAt: 0,
      },
    ],
  });
  expect(answer.citations[0].verified).toBe(true);
  expect(calls).toBe(2);
}, 15000);
