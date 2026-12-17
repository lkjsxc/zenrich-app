import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanOcrText } from "../src/core/ocr";
import { transcribeRemote } from "../src/ai/providers";
afterEach(() => vi.unstubAllGlobals());
describe("text and speech boundaries", () => {
  it("joins only Japanese OCR spaces while preserving paragraphs and English words", () => {
    expect(
      cleanOcrText(
        "文化 人 類 学 と フィ ー ル ド ワ ー ク\nEnglish words remain.\n観察 す る 。",
        "jpn+eng",
      ),
    ).toBe("文化人類学とフィールドワーク\nEnglish words remain.\n観察する。");
  });
  it("sends only the dedicated speech key and never retries a busy provider", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("window", {});
    await expect(
      transcribeRemote(
        "https://speech.example/v1",
        "speech-model",
        new File(["test"], "a.wav"),
        new AbortController().signal,
        "speech-test-key",
      ),
    ).rejects.toThrow("no automatic retry");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]).toMatchObject({
      headers: { Authorization: "Bearer speech-test-key" },
      credentials: "omit",
      redirect: "error",
    });
  });
  it("distinguishes a valid silent section from an invalid response", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ text: "" })))
      .mockResolvedValueOnce(new Response("null"));
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("window", {});
    const args = [
      "http://127.0.0.1:8765/v1",
      "model",
      new File(["test"], "a.wav"),
      new AbortController().signal,
    ] as const;
    expect(await transcribeRemote(...args)).toContain("No speech returned");
    await expect(transcribeRemote(...args)).rejects.toThrow("No transcript");
    expect(fetch.mock.calls[0][1].headers).toEqual({});
  });
});
