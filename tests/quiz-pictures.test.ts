import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Provider } from "../src/core/schema";
import type { Picture } from "../src/ai/pictures";
import { solveQuiz, type Quiz } from "../src/ai/study";
import { generateLocal } from "../src/ai/local";
import { localProvider } from "../src/ai/local-provider";
import { providerRequest } from "../src/ai/providers";
import { quizPictures } from "../src/study/quiz-pictures";
import { readMaterial } from "../src/archive/source";

vi.mock("../src/archive/source", () => ({ readMaterial: vi.fn() }));
vi.mock("../src/ai/local", () => ({ generateLocal: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

const quiz: Quiz = {
  title: "Practice",
  statement: "Which one is a circle?",
  questions: [
    {
      id: "q1",
      text: "Choose one.",
      kind: "single",
      options: ["[図 0000000a]", "[図 0000000b]"],
    },
  ],
};
const provider = (protocol: Provider["protocol"]): Provider => ({
  protocol,
  baseUrl: "https://ai.example/v1",
  model: "m",
  maxTokens: 100,
  contextChars: 10000,
  instruction: "",
});
const picture: Picture = { at: "q1 choice 1", type: "image/png", data: "QUJD" };
const signal = new AbortController().signal;

it("puts each picture after its place in every provider's own form", () => {
  const body = (protocol: Provider["protocol"]) =>
    providerRequest(provider(protocol), "quiz", "", "rules", [picture])
      .body as any;
  const url = "data:image/png;base64,QUJD";
  const label = "Picture: q1 choice 1";
  expect(body("openai").messages[1].content).toEqual([
    { type: "text", text: "quiz" },
    { type: "text", text: label },
    { type: "image_url", image_url: { url } },
  ]);
  expect(body("responses").input[0].content).toEqual([
    { type: "input_text", text: "quiz" },
    { type: "input_text", text: label },
    { type: "input_image", image_url: url },
  ]);
  expect(body("gemini").contents[0].parts).toEqual([
    { text: "quiz" },
    { text: label },
    { inlineData: { mimeType: "image/png", data: "QUJD" } },
  ]);
  expect(body("anthropic").messages[0].content).toEqual([
    { type: "text", text: "quiz" },
    { type: "text", text: label },
    {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "QUJD" },
    },
  ]);
  expect(
    (providerRequest(provider("openai"), "quiz", "").body as any).messages[1]
      .content,
  ).toBe("quiz");
});

function answers(...replies: [number, unknown][]) {
  const sent: any[] = [];
  vi.stubGlobal("window", {});
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    const [status, data] = replies[sent.length - 1];
    return new Response(JSON.stringify(data), { status });
  });
  return sent;
}
const reply = {
  choices: [
    {
      message: {
        content: JSON.stringify({
          certain: true,
          explanation: "x",
          answers: [{ id: "q1", choices: [2], text: "" }],
        }),
      },
    },
  ],
};

it("asks again without pictures when the model does not take any", async () => {
  const sent = answers(
    [404, { error: { message: "No endpoints support image input" } }],
    [200, reply],
  );
  const p = provider("openai");
  const solved = await solveQuiz(p, quiz, "", signal, "key", [picture]);
  expect(solved.answers[0].choices).toEqual([2]);
  expect(sent).toHaveLength(2);
  expect(sent[0].messages[0].content).toContain("Look at each of them");
  expect(sent[1].messages[0].content).toContain("a picture you cannot see");
  expect(typeof sent[1].messages[1].content).toBe("string");
});

it("keeps a refused key or a busy service as it is", async () => {
  for (const status of [401, 429]) {
    const sent = answers([status, {}]);
    await expect(
      solveQuiz(provider("openai"), quiz, "", signal, "key", [picture]),
    ).rejects.toMatchObject({ status });
    expect(sent).toHaveLength(1);
  }
});

const written: Quiz = {
  title: "Practice",
  statement: "What does it show? [図]",
  questions: [{ id: "q1", text: "", kind: "word", options: [] }],
};
const figure: Picture = { ...picture, at: "statement" };
const said = (solution: object) => ({
  choices: [{ message: { content: JSON.stringify(solution) } }],
});
const word = {
  certain: true,
  explanation: "x",
  answers: [{ id: "q1", choices: [], text: "34" }],
};

it("answers a written question with a figure, listed to check when the AI did not see it", async () => {
  const p = provider("openai");
  const unseen = {
    certain: false,
    basis: "unsure",
    explanation: expect.stringMatching(/^図を見ずに答えました。.*x$/),
    answers: word.answers,
  };
  let sent = answers([200, said(word)], [200, said(word)]);
  expect(await solveQuiz(p, written, "", signal, "key")).toMatchObject(unseen);
  // One of two pictures could not be read.
  const two = { ...written, statement: "Compare. [図: left] [図 0a1b2c3d]" };
  expect(await solveQuiz(p, two, "", signal, "key", [figure])).toMatchObject(
    unseen,
  );
  expect(sent).toHaveLength(2);
  sent = answers([200, said(word)]);
  const solved = await solveQuiz(p, written, "", signal, "key", [figure]);
  expect(solved).toMatchObject({ certain: true, answers: word.answers });
  expect(solved.basis).toBeUndefined();
  expect(sent).toHaveLength(1);
  // A model that takes no pictures is asked again without them.
  sent = answers([404, {}], [200, said(word)]);
  expect(
    await solveQuiz(p, written, "", signal, "key", [figure]),
  ).toMatchObject(unseen);
  expect(sent).toHaveLength(2);
});

it("lists the bundled model's answers from pictures as answers to check", async () => {
  vi.mocked(generateLocal).mockResolvedValueOnce(JSON.stringify(word));
  expect(
    await solveQuiz(localProvider, written, "", signal, undefined, [figure]),
  ).toMatchObject({ certain: false, basis: "unsure", answers: word.answers });
  const choice = { ...word, answers: [{ id: "q1", choices: [2], text: "" }] };
  vi.mocked(generateLocal).mockResolvedValueOnce(JSON.stringify(choice));
  expect(
    await solveQuiz(localProvider, quiz, "", signal, undefined, [picture]),
  ).toMatchObject({ certain: false, basis: "unsure", answers: choice.answers });
  // An empty written answer is asked for once more, with a schema that needs text.
  const empty = {
    ...word,
    certain: false,
    answers: [{ ...word.answers[0], text: "" }],
  };
  vi.mocked(generateLocal)
    .mockResolvedValueOnce(JSON.stringify(empty))
    .mockResolvedValueOnce(JSON.stringify({ ...word, certain: false }));
  expect(
    await solveQuiz(localProvider, written, "", signal, undefined, [figure]),
  ).toMatchObject({ certain: false, basis: "unsure", answers: word.answers });
  expect(JSON.stringify(vi.mocked(generateLocal).mock.lastCall)).toContain(
    '"text":{"type":"string","minLength":1',
  );
});

const sizes: number[][] = [];
beforeEach(() => {
  sizes.length = 0;
  vi.mocked(readMaterial).mockReset();
  vi.stubGlobal("createImageBitmap", async () => ({
    width: 2000,
    height: 1000,
    close() {},
  }));
  vi.stubGlobal("document", {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({
          fillRect() {},
          drawImage: () => sizes.push([canvas.width, canvas.height]),
        }),
        toDataURL: () => "data:image/png;base64,QUJD",
      };
      return canvas;
    },
  });
});
const png = () =>
  new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]));

it("draws a quiz's pictures small enough and skips unreadable ones", async () => {
  vi.mocked(readMaterial)
    .mockResolvedValueOnce(png())
    .mockRejectedValueOnce(new Error("Study refused access"))
    .mockResolvedValueOnce(new Response("<html>Sign in</html>"))
    .mockResolvedValueOnce(png());
  const sources = ["statement", "q1", "q1 choice 1", "q1 choice 2"].map(
    (at) => ({ at, url: `https://cdn.nnn.ed.nico/${at.length}.png` }),
  );
  expect(await quizPictures(sources, true, signal)).toEqual([
    { at: "statement", type: "image/png", data: "QUJD" },
    { at: "q1 choice 2", type: "image/png", data: "QUJD" },
  ]);
  expect(sizes).toEqual([
    [512, 256],
    [256, 128],
  ]);
});

it("stops reading pictures when the run stops", async () => {
  const stop = new AbortController();
  vi.mocked(readMaterial).mockImplementation(async () => {
    stop.abort();
    throw new Error("Aborted");
  });
  const source = { at: "q1", url: "https://cdn.nnn.ed.nico/1.png" };
  await expect(
    quizPictures([source, source], true, stop.signal),
  ).rejects.toThrow();
  expect(readMaterial).toHaveBeenCalledTimes(1);
});
