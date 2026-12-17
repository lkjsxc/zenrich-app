import { beforeEach, expect, it, vi } from "vitest";
import { localProvider } from "../src/ai/local-provider";
import { generate } from "../src/ai/providers";
import { summarize, summaryContext } from "../src/ai/summary";

vi.mock("../src/ai/providers", () => ({ generate: vi.fn() }));
const notes = [
  { id: "a", title: "講演", body: "他人の個性を尊重する。" },
  {
    id: "b",
    title: "資料",
    body: "金力には責任を伴う。",
    sourceUrl: "https://example.org/source",
  },
];
const signal = new AbortController().signal;
beforeEach(() => vi.clearAllMocks());

it("sends the full preview and language and length requests to the chosen provider", async () => {
  const options = { language: "Japanese", maxChars: 100 };
  const context = summaryContext(localProvider, notes, options);
  expect(context.error).toBe("");
  expect(context.prompt).toContain("Japanese in at most 100 characters");
  expect(context.prompt).toContain("[S1] 講演\n他人の個性を尊重する。");
  expect(context.prompt).toContain(
    "[S2] 資料\nSource: https://example.org/source\n金力には責任を伴う。",
  );
  vi.mocked(generate).mockResolvedValueOnce("要約 [S1] [S2]");
  expect(await summarize(localProvider, notes, signal, options)).toBe(
    "要約 [S1] [S2]",
  );
  expect(generate).toHaveBeenCalledExactlyOnceWith(
    localProvider,
    context.prompt,
    signal,
  );
});

it("supports explicit external selection and propagates failure without retry", async () => {
  const external = {
    ...localProvider,
    baseUrl: "https://example.org/v1",
    model: "external",
  };
  vi.mocked(generate).mockRejectedValueOnce(new Error("Unavailable"));
  await expect(summarize(external, notes, signal)).rejects.toThrow(
    "Unavailable",
  );
  expect(generate).toHaveBeenCalledExactlyOnceWith(
    external,
    expect.stringContaining("language of the source"),
    signal,
  );
});

it("rejects missing, incomplete, oversized or cancelled input before generation", async () => {
  await expect(summarize(localProvider, [], signal)).rejects.toThrow(/text/);
  await expect(
    summarize(localProvider, [...notes, { ...notes[0], body: " " }], signal),
  ).rejects.toThrow(/text/);
  await expect(
    summarize(localProvider, notes, signal, { maxChars: -2 }),
  ).rejects.toThrow(/length/);
  await expect(
    summarize({ ...localProvider, contextChars: 20 }, notes, signal),
  ).rejects.toThrow(/budget/);
  await expect(
    summarize(localProvider, notes, AbortSignal.abort()),
  ).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});
