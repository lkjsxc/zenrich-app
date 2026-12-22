import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
// Use the real PDF reader. Node has no page to fetch from, so serve the app's
// CMap address from the package that prepare-runtime copies it from.
vi.mock("pdfjs-dist", async () => {
  const pdf = await vi.importActual<typeof import("pdfjs-dist")>(
    "pdfjs-dist/legacy/build/pdf.mjs",
  );
  return {
    ...pdf,
    GlobalWorkerOptions: {},
    getDocument: (source: { data: ArrayBuffer; cMapUrl?: string }) => {
      pdf.GlobalWorkerOptions.workerSrc = resolve(
        "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
      );
      return pdf.getDocument({
        ...source,
        cMapUrl:
          source.cMapUrl === "./runtime/cmaps/"
            ? resolve("node_modules/pdfjs-dist/cmaps") + "/"
            : source.cMapUrl,
      });
    },
  };
});
import { extractDocument } from "../src/core/documents";

function japanesePdf() {
  // "期末試験" in Shift_JIS, drawn with the predefined 90ms-RKSJ-H CMap.
  const text =
    "BT /E 14 Tf 72 760 Td (Lecture 3: Introduction to statistics) Tj /J 14 Tf 0 -30 Td <8AFA96968E8E8CB1> Tj ET";
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</E 5 0 R/J 6 0 R>>>>>>",
    `<</Length ${text.length}>>stream\n${text}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    "<</Type/Font/Subtype/Type0/BaseFont/HeiseiMin-W3-90ms-RKSJ-H/Encoding/90ms-RKSJ-H/DescendantFonts[7 0 R]>>",
    "<</Type/Font/Subtype/CIDFontType0/BaseFont/HeiseiMin-W3/CIDSystemInfo<</Registry(Adobe)/Ordering(Japan1)/Supplement 2>>/FontDescriptor 8 0 R>>",
    "<</Type/FontDescriptor/FontName/HeiseiMin-W3/Flags 6/FontBBox[-123 -257 1001 910]/ItalicAngle 0/Ascent 709/Descent -241/CapHeight 709/StemV 69>>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(at).padStart(10, "0")} 00000 n \n`;
  });
  const xref = body.length;
  body += `xref\n0 9\n0000000000 65535 f \n${offsets.join("")}trailer<</Size 9/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new File([body], "lecture.pdf", { type: "application/pdf" });
}

it("keeps Japanese PDF text that uses a predefined character map", async () => {
  const body = await extractDocument(japanesePdf());
  expect(body).toContain("Introduction to statistics");
  expect(body).toContain("期末試験");
});
