import { mkdir, copyFile, readdir, rm, cp } from "node:fs/promises";
// OCR code and Japanese/English data ship locally; documents never go to a CDN.
await rm("public/runtime/ocr", { recursive: true, force: true });
await mkdir("public/runtime/ocr", { recursive: true });
await copyFile(
  "node_modules/tesseract.js/dist/worker.min.js",
  "public/runtime/ocr/worker.min.js",
);
for (const name of await readdir("node_modules/tesseract.js-core"))
  if (/^tesseract-core(?:-(?:relaxed)?simd)?-lstm\.wasm\.js$/.test(name))
    await copyFile(
      `node_modules/tesseract.js-core/${name}`,
      `public/runtime/ocr/${name}`,
    );
for (const lang of ["eng", "jpn"])
  await copyFile(
    `node_modules/@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`,
    `public/runtime/ocr/${lang}.traineddata.gz`,
  );
await mkdir("public/runtime", { recursive: true });
// Character maps that PDF text extraction needs for many Japanese PDFs.
await rm("public/runtime/cmaps", { recursive: true, force: true });
await cp("node_modules/pdfjs-dist/cmaps", "public/runtime/cmaps", {
  recursive: true,
});

// Retire the removed embedding runtime without touching local OCR resources.
for (const suffix of ["mjs", "wasm"])
  await rm(`public/runtime/ort-wasm-simd-threaded.asyncify.${suffix}`, {
    force: true,
  });
