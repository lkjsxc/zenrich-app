import { createWorker, type Worker as OcrWorker } from "tesseract.js";
export type OcrLanguage = "jpn+eng" | "eng";
export function cleanOcrText(text: string, language: OcrLanguage) {
  // Tesseract inserts word spaces between Japanese glyphs. Preserve line breaks
  // and Latin word spacing; never guess or rewrite recognized characters.
  return (
    language === "jpn+eng"
      ? text.replace(
          /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。])[ \t]+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。])/gu,
          "",
        )
      : text
  ).trim();
}
export async function createOcr(
  language: OcrLanguage,
  signal: AbortSignal,
  progress: (s: string) => void,
) {
  signal.throwIfAborted();
  const base = new URL("runtime/ocr/", document.baseURI).href;
  let worker: OcrWorker | undefined;
  const stop = () => {
    void worker?.terminate();
  };
  signal.addEventListener("abort", stop, { once: true });
  const ready = createWorker(language, 1, {
    workerPath: base + "worker.min.js",
    corePath: base,
    langPath: base,
    workerBlobURL: false,
    logger: (m) => progress(`${m.status} · ${Math.round(m.progress * 100)}%`),
  }).then(async (w) => {
    worker = w;
    if (signal.aborted) await w.terminate();
    return w;
  });
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new DOMException("OCR cancelled.", "AbortError"));
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    worker = await Promise.race([ready, cancelled]);
    signal.throwIfAborted();
  } catch (e) {
    signal.removeEventListener("abort", stop);
    signal.removeEventListener("abort", cancel);
    throw e;
  }
  return {
    async recognize(image: HTMLCanvasElement | File) {
      signal.throwIfAborted();
      const result = await Promise.race([worker!.recognize(image), cancelled]);
      signal.throwIfAborted();
      return cleanOcrText(result.data.text, language);
    },
    async close() {
      signal.removeEventListener("abort", stop);
      signal.removeEventListener("abort", cancel);
      await worker?.terminate();
    },
  };
}
