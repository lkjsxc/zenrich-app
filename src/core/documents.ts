import { db, newNote } from "./db";
import { withWorkspaceImport } from "./workspace-import";
import { createOcr, type OcrLanguage } from "./ocr";
import {
  INLINE_IMAGE,
  animatedGif,
  identifyDocument,
  inlineImage,
  decodeDocumentText,
} from "./document-formats";
import { readDocumentHtml } from "./document-html";
import { joinSvgText, openSvg } from "./svg-picture";
export { DOCUMENT_ACCEPT } from "./document-formats";
export type DocumentOptions = {
  course?: string;
  sourceUrl?: string;
  title?: string;
  ocr?: "auto" | "always" | "never";
  language?: OcrLanguage;
  /** Mark a page or picture without readable text instead of refusing the file. */
  gaps?: boolean;
  signal?: AbortSignal;
  progress?: (message: string) => void;
  recognize?: (image: HTMLCanvasElement | File) => Promise<string>;
};
export async function extractDocument(
  file: File,
  options: DocumentOptions = {},
) {
  if (file.size > 50 * 1024 * 1024)
    throw new Error("Choose a file smaller than 50 MB.");
  const signal = options.signal ?? new AbortController().signal;
  const progress = options.progress ?? (() => {});
  signal.throwIfAborted();
  let body = "",
    usedAnyOcr = false,
    ocr: Awaited<ReturnType<typeof createOcr>> | undefined;
  const recognize = async (image: HTMLCanvasElement | File, page: string) => {
    signal.throwIfAborted();
    usedAnyOcr = true;
    if (options.recognize) {
      const local = await options.recognize(image);
      signal.throwIfAborted();
      if (local.trim()) return local;
    }
    ocr ??= await createOcr(options.language ?? "jpn+eng", signal, (s) =>
      progress(`${page} · ${s}`),
    );
    progress(`${page} · Reading text on this device…`);
    return ocr.recognize(image);
  };
  try {
    const { format, extension } = await identifyDocument(file);
    if (format === "pdf") {
      const pdf = await import("pdfjs-dist");
      pdf.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/build/pdf.worker.min.mjs",
        import.meta.url,
      ).href;
      const loading = pdf.getDocument({
        data: await file.arrayBuffer(),
        // Japanese PDFs often name a predefined CMap (90ms-RKSJ-H, UniJIS-…)
        // instead of embedding one. Without these files their text is lost.
        cMapUrl: "./runtime/cmaps/",
      });
      const cancel = () => {
        void loading.destroy();
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const doc = await loading.promise;
        if (doc.numPages > 500)
          throw new Error("Split PDFs longer than 500 pages.");
        let scanned = 0;
        for (let i = 1; i <= doc.numPages; i++) {
          signal.throwIfAborted();
          progress(`Page ${i}/${doc.numPages} · Extracting text…`);
          const page = await doc.getPage(i),
            text = await page.getTextContent();
          let content = text.items
            .map((item) =>
              "str" in item
                ? item.str + ("hasEOL" in item && item.hasEOL ? "\n" : " ")
                : "",
            )
            .join("")
            .trim();
          const operations = await page.getOperatorList();
          const hasImages = operations.fnArray.some((op) =>
            [
              pdf.OPS.paintImageXObject,
              pdf.OPS.paintInlineImageXObject,
              pdf.OPS.paintImageMaskXObject,
              pdf.OPS.paintImageXObjectRepeat,
            ].includes(op),
          );
          const nativeText = content;
          let usedOcr = false;
          if (
            options.ocr === "always" ||
            (options.ocr !== "never" &&
              (hasImages || content.replace(/\s/g, "").length < 20))
          ) {
            if (++scanned > 100)
              throw new Error(
                "This PDF needs OCR on more than 100 pages. Split it into smaller files.",
              );
            const raw = page.getViewport({ scale: 1 });
            const scale = Math.min(
              2,
              Math.sqrt(4_000_000 / (raw.width * raw.height)),
            );
            const viewport = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            try {
              await page.render({ canvas, viewport }).promise;
              const recognized = (
                await recognize(canvas, `Page ${i}/${doc.numPages}`)
              ).trim();
              signal.throwIfAborted();
              if (
                !recognized &&
                !options.gaps &&
                (hasImages || (!nativeText.trim() && operations.fnArray.length))
              )
                throw new Error(
                  `No readable text on page ${i}/${doc.numPages}. Import a clearer copy; no partial document was saved.`,
                );
              content =
                nativeText && recognized && nativeText !== recognized
                  ? `${nativeText}\n\n### Text recognized from page image\n\n${recognized}`
                  : recognized || nativeText;
              usedOcr = true;
            } finally {
              canvas.width = canvas.height = 0;
            }
          }
          body += `\n\n## Page ${i}${usedOcr ? " · OCR" : ""}\n\n${content || "[No readable text on this page.]"}`;
          page.cleanup();
          if (body.length > 2_000_000)
            throw new Error(
              "Extracted text exceeds two million characters. Split the document.",
            );
        }
      } finally {
        signal.removeEventListener("abort", cancel);
        await loading.destroy();
      }
    } else if (format === "image") {
      const svg =
        extension === "svg"
          ? await openSvg(
              decodeDocumentText(await file.arrayBuffer(), file.type),
              signal,
            )
          : undefined;
      const image = svg?.canvas ?? (await createImageBitmap(file));
      try {
        // Tile long screenshots at their original resolution. Shrinking the
        // entire image to four megapixels made the lower pages unreadable.
        const tile = 2000,
          overlap = 160;
        const columns = Math.max(
          1,
          Math.ceil((image.width - overlap) / (tile - overlap)),
        );
        const rows = Math.max(
          1,
          Math.ceil((image.height - overlap) / (tile - overlap)),
        );
        if (columns * rows > 100)
          throw new Error(
            "This image needs more than 100 OCR regions. Split it into smaller images.",
          );
        const sections: string[] = [];
        let readable = false;
        for (let row = 0; row < rows; row++)
          for (let column = 0; column < columns; column++) {
            signal.throwIfAborted();
            const x = column * (tile - overlap),
              y = row * (tile - overlap);
            const canvas = document.createElement("canvas");
            canvas.width = Math.min(tile, image.width - x);
            canvas.height = Math.min(tile, image.height - y);
            try {
              const ctx = canvas.getContext("2d")!;
              ctx.fillStyle = "white";
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(
                image,
                x,
                y,
                canvas.width,
                canvas.height,
                0,
                0,
                canvas.width,
                canvas.height,
              );
              const label = `Image region ${row * columns + column + 1}/${rows * columns} · x=${x}, y=${y}`;
              progress(`${label} · Reading text…`);
              const text = (await recognize(canvas, label)).trim();
              let marked = false;
              if (!text && !svg?.text) {
                // Empty margins are fine; a later region with visible marks
                // and no recognized text must not turn into a successful import.
                const pixels = ctx.getImageData(
                  0,
                  0,
                  canvas.width,
                  canvas.height,
                ).data;
                const stride = Math.max(
                  4,
                  Math.ceil(pixels.length / 400_000) * 4,
                );
                let ink = 0;
                for (let p = 0; p < pixels.length && ink <= 10; p += stride)
                  if (Math.min(pixels[p], pixels[p + 1], pixels[p + 2]) < 235)
                    ink++;
                marked = ink > 10;
                if (marked && !options.gaps)
                  throw new Error(
                    `No readable text in ${label}. Import a clearer copy; no partial document was saved.`,
                  );
              }
              readable ||= !!text;
              sections.push(
                rows * columns === 1
                  ? text
                  : `## ${label}\n\n${text || (marked ? "[No readable text in this picture.]" : "[Blank image region.]")}`,
              );
            } finally {
              canvas.width = canvas.height = 0;
            }
          }
        body = readable ? sections.join("\n\n") : "";
        if (svg) body = joinSvgText(svg.text, body);
        if (
          body &&
          extension === "gif" &&
          animatedGif(new Uint8Array(await file.arrayBuffer()))
        )
          body = `[Animated picture: only its first frame was read.]\n\n${body}`;
      } finally {
        if ("close" in image) image.close();
        else image.width = image.height = 0;
      }
    } else if (format === "office") {
      const { extractOffice } = await import("./office-document");
      body = await extractOffice(file, {
        signal,
        progress,
        recognize: async (image, label) => {
          if (options.ocr === "never")
            throw new Error(
              "This document includes images. Enable OCR to read the complete material.",
            );
          if (/\.svg$/i.test(image.name)) {
            const svg = await openSvg(
              decodeDocumentText(await image.arrayBuffer()),
              signal,
            );
            try {
              return joinSvgText(
                svg.text,
                (await recognize(svg.canvas, label)).trim(),
              );
            } finally {
              svg.canvas.width = svg.canvas.height = 0;
            }
          }
          if (!/\.gif$/i.test(image.name)) return recognize(image, label);
          // Like a GIF on its own: draw the first frame, and say so.
          const frame = await createImageBitmap(image);
          const canvas = document.createElement("canvas");
          canvas.width = frame.width;
          canvas.height = frame.height;
          try {
            const ctx = canvas.getContext("2d")!;
            ctx.fillStyle = "white";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(frame, 0, 0);
            const text = (await recognize(canvas, label)).trim();
            return text &&
              animatedGif(new Uint8Array(await image.arrayBuffer()))
              ? `[Animated picture: only its first frame was read.]\n\n${text}`
              : text;
          } finally {
            frame.close();
            canvas.width = canvas.height = 0;
          }
        },
      });
    } else if (format === "html") {
      const html = decodeDocumentText(await file.arrayBuffer(), file.type);
      const extracted = readDocumentHtml(
        html,
        options.sourceUrl || "https://import.invalid/",
        (url) => url,
      );
      if (extracted.assets.some((url) => !INLINE_IMAGE.test(url)))
        throw new Error(
          "This HTML file contains linked or embedded materials. Collect it through Study, or import the complete PDF/Office file and its attachments.",
        );
      body = extracted.text;
      if (extracted.assets.length > 100)
        throw new Error(
          "This HTML file contains more than 100 images. Split it into smaller files.",
        );
      for (const [index, source] of extracted.assets.entries()) {
        signal.throwIfAborted();
        if (source.length > 70 * 1024 * 1024)
          throw new Error("The embedded image exceeds 50 MB.");
        const blob = inlineImage(source);
        const text = await extractDocument(
          new File([blob], `image-${index + 1}`, { type: blob.type }),
          options,
        ).catch((error) => {
          if (
            options.gaps &&
            error instanceof Error &&
            error.message.startsWith("No readable text")
          )
            return "[No readable text in this picture.]";
          throw error;
        });
        body += `\n\n## Embedded image ${index + 1}/${extracted.assets.length}\n\n${text}`;
        if (body.length > 2_000_000)
          throw new Error(
            "Extracted text exceeds two million characters. Split the document; no text was omitted.",
          );
      }
    } else {
      body = decodeDocumentText(await file.arrayBuffer(), file.type);
      if (body.includes("\u0000"))
        throw new Error(
          "This file contains binary data. Save it as UTF-8 text or a supported document.",
        );
    }
    signal.throwIfAborted();
    if (body.length > 2_000_000)
      throw new Error(
        "Extracted text exceeds two million characters. Split the document.",
      );
    if (
      !body
        .replace(
          /## Page \d+( · OCR)?|## Embedded image \d+\/\d+|\[No readable text (on this page|in this picture)\.\]/g,
          "",
        )
        .trim()
    )
      throw new Error(
        "No readable text was found. Try a clearer scan or select OCR every page.",
      );
    return `${usedAnyOcr ? "Machine-extracted text (OCR). Review names, numbers, tables and formulas against the original material.\n\n" : ""}${body.trim()}`;
  } finally {
    await ocr?.close();
  }
}
export async function importDocument(
  file: File,
  options: DocumentOptions = {},
) {
  return withWorkspaceImport(() => saveDocument(file, options));
}
async function saveDocument(file: File, options: DocumentOptions = {}) {
  const body = await extractDocument(file, options);
  options.signal?.throwIfAborted();
  const note = newNote({
    title: (options.title?.trim() || file.name.replace(/\.[^.]+$/, "")).slice(
      0,
      300,
    ),
    body,
    course: options.course?.trim().slice(0, 200) ?? "",
    sourceUrl: options.sourceUrl?.trim().slice(0, 2000) ?? "",
    kind: /\.(vtt|srt)$/i.test(file.name) ? "transcript" : "document",
  });
  await db.notes.add(note);
  return note;
}
