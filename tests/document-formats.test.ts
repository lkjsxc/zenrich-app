import { afterEach, beforeEach, expect, it } from "vitest";
import { vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  animatedGif,
  identifyDocument,
  decodeDocumentText,
  documentFilename,
} from "../src/core/document-formats";
import { extractHtml, readMaterial } from "../src/archive/source";
import { assistantContext } from "../src/ai/assistant-context";
beforeEach(() => vi.stubGlobal("DOMParser", new JSDOM().window.DOMParser));
afterEach(() => vi.unstubAllGlobals());

it("recognizes content signatures, server filenames and Office MIME types", async () => {
  expect(
    await identifyDocument(
      new File(["%PDF-1.7\n"], "download", {
        type: "application/octet-stream",
      }),
    ),
  ).toMatchObject({ format: "pdf" });
  expect(
    await identifyDocument(
      new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "wrong.jpg"),
    ),
  ).toMatchObject({ extension: "png" });
  expect(
    await identifyDocument(
      new File(["binary"], "download", {
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      }),
    ),
  ).toMatchObject({ format: "office" });
  expect(
    documentFilename(
      "https://www.nnn.ed.nico/download?id=3",
      "attachment; filename*=UTF-8''%E8%AC%9B%E7%BE%A9.docx",
    ),
  ).toBe("講義.docx");
  await expect(
    identifyDocument(
      new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], "encrypted.xlsx"),
    ),
  ).rejects.toThrow("legacy Office or encrypted");
});

it("keeps text that starts with BM as text while recognizing real BMP headers", async () => {
  for (const [body, name, type, extension] of [
    ["BM25 is a ranking function.\n", "bm25.txt", "text/plain", "txt"],
    ["BMI,weight\n22,60\n", "bmi.csv", "text/csv", "csv"],
  ])
    expect(await identifyDocument(new File([body], name, { type }))).toEqual({
      format: "text",
      extension,
    });
  // 1x1 24-bit BMP: 14-byte file header, 40-byte info header, one padded row.
  const bmp = new Uint8Array(58);
  bmp.set([0x42, 0x4d, 58, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40]);
  bmp.set([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 24], 18);
  expect(await identifyDocument(new File([bmp], "download"))).toEqual({
    format: "image",
    extension: "bmp",
  });
});
it("recognizes GIF pictures, also embedded ones, and tells an animation", async () => {
  // One white pixel, with a comment block; then the same picture twice.
  const head = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0x80, 0, 0];
  const colors = [255, 255, 255, 0, 0, 0];
  const comment = [0x21, 0xfe, 2, 0x2c, 0x2c, 0];
  const picture = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
  const still = [...head, ...colors, ...comment, ...picture, 0x3b];
  const moving = [...head, ...colors, ...picture, ...comment, ...picture, 0x3b];
  for (const name of ["download", "figure.gif", "wrong.png"])
    expect(
      await identifyDocument(new File([new Uint8Array(still)], name)),
    ).toEqual({ format: "image", extension: "gif" });
  expect(animatedGif(new Uint8Array(still))).toBe(false);
  expect(animatedGif(new Uint8Array(moving))).toBe(true);
  expect(animatedGif(new Uint8Array(moving.slice(0, 30)))).toBe(false);
  const inline = `data:image/gif;base64,${btoa(String.fromCharCode(...still))}`;
  expect(
    extractHtml(`<p>Text</p><img src="${inline}">`, "https://www.nnn.ed.nico/m")
      .assets,
  ).toEqual([inline]);
});
it("recognizes SVG pictures by name, type, content and as page data", async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%"><text>図 #1</text></svg>`;
  const illustrator = `<?xml version="1.0" encoding="utf-8"?>\n<!-- Generator -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [\n<!ENTITY ns "x">\n]>\n${svg}`;
  for (const [body, name, type] of [
    [svg, "figure.svg", "text/plain"],
    [svg, "download", ""],
    [svg, "download", "image/svg+xml"],
    [illustrator, "figure.xml", "application/xml"],
  ])
    expect(await identifyDocument(new File([body], name, { type }))).toEqual({
      format: "image",
      extension: "svg",
    });
  expect(
    await identifyDocument(new File(["<list><svg/></list>"], "data.xml")),
  ).toEqual({ format: "text", extension: "xml" });
  const bytes = new TextEncoder().encode(svg);
  for (const inline of [
    `data:image/svg+xml;base64,${btoa(String.fromCharCode(...bytes))}`,
    `data:image/svg+xml,${encodeURIComponent(svg)}`,
    `data:image/svg+xml;charset=utf-8,${svg.replace("#", "%23")}`,
  ]) {
    const { assets } = extractHtml(
      `<p>Text</p><img src='${inline}'>`,
      "https://www.nnn.ed.nico/m",
    );
    expect(assets).toHaveLength(1);
    const read = await readMaterial(assets[0], new AbortController().signal);
    expect(read.headers.get("content-type")).toBe("image/svg+xml");
    expect(await read.text()).toBe(svg);
  }
  // Quotes inside a quoted CSS address belong to the picture.
  expect(
    extractHtml(
      `<style>p{background:url("data:image/svg+xml,%3Csvg xmlns='x'/%3E")}</style><p>Text</p>`,
      "https://www.nnn.ed.nico/m",
    ).assets,
  ).toEqual(["data:image/svg+xml,%3Csvg xmlns='x'/%3E"]);
});
it("decodes Japanese legacy text and UTF-16 through the final line", () => {
  expect(
    decodeDocumentText(new Uint8Array([0x93, 0xfa, 0x96, 0x7b]).buffer),
  ).toBe("日本");
  expect(
    decodeDocumentText(
      new Uint8Array([0xff, 0xfe, 0x41, 0, 0x0a, 0, 0x5a, 0]).buffer,
    ),
  ).toBe("A\nZ");
});
it("reads all HTML regions, hidden pages, lazy images, embeds and downloadable files", () => {
  const result = extractHtml(
    '<main>First region</main><article>Last region</article><section hidden>Hidden page text</section><img src="placeholder.png" data-original="/full.png"><iframe src="/embed"></iframe><object data="/slides.pptx"></object><a download href="/download?id=1">File</a>',
    "https://www.nnn.ed.nico/material",
  );
  expect(result.text).toContain("First region");
  expect(result.text).toContain("Last region");
  expect(result.text).toContain("Hidden page text");
  expect(result.assets).toEqual([
    "https://www.nnn.ed.nico/full.png",
    "https://www.nnn.ed.nico/embed",
    "https://www.nnn.ed.nico/slides.pptx",
    "https://www.nnn.ed.nico/download?id=1",
  ]);
});
it("finds inline images, background page images and PDF viewer originals", () => {
  const result = extractHtml(
    '<div style="background-image:url(/page-2.png)">Page</div><img src="data:image/png;base64,aGVsbG8="><iframe src="/pdfjs/viewer.html?file=%2Flecture.pdf"></iframe>',
    "https://www.nnn.ed.nico/material",
  );
  expect(result.assets).toEqual([
    "https://www.nnn.ed.nico/page-2.png",
    "data:image/png;base64,aGVsbG8=",
    "https://www.nnn.ed.nico/lecture.pdf",
  ]);
});
it("refuses a partial viewer or unsupported external attachment with a reason", () => {
  expect(() =>
    extractHtml(
      "<main>Intro</main><canvas></canvas>",
      "https://www.nnn.ed.nico/material",
    ),
  ).toThrow("canvas viewer");
  expect(() =>
    extractHtml(
      '<main>Intro</main><iframe src="https://elsewhere.test/file"></iframe>',
      "https://www.nnn.ed.nico/material",
    ),
  ).toThrow("outside the supported");
});
it("keeps table columns separate and nested srcdoc text without executing it", () => {
  const result = extractHtml(
    '<article><table><tr><td>A</td><td>B</td></tr></table></article><iframe srcdoc="&lt;main&gt;Final inline page&lt;/main&gt;"></iframe><script>alert(1)</script>',
    "https://www.nnn.ed.nico/material",
  );
  expect(result.text).toContain("A\tB");
  expect(result.text).toContain("Final inline page");
  expect(result.text).not.toContain("alert");
});
it("keeps powers and indices of a lecture page apart from the number before them", () => {
  const { text } = extractHtml(
    "<main><p>2<sup>5</sup> = 32, H<sub>2</sub>O<sup></sup></p></main>",
    "https://www.nnn.ed.nico/material",
  );
  expect(text).toBe("2^{5} = 32, H_{2}O");
});
it("previews every source ending and blocks over-budget assistant requests without clipping", () => {
  const notes = [1, 2].map((n) => ({
    id: String(n),
    title: `Material ${n}`,
    body: "Body ".repeat(1000) + `TAIL ${n}`,
    sourceUrl: "",
  }));
  const blocked = assistantContext("Question", notes, 500);
  expect(blocked.prompt).toContain("TAIL 1");
  expect(blocked.prompt).toContain("TAIL 2");
  expect(blocked.error).toContain("No text has been omitted or sent");
  expect(assistantContext("Question", notes, 20000).error).toBe("");
});

it("uses the largest picture source and a declared base without losing hidden image pages", () => {
  const result = extractHtml(
    '<head><base href="/pages/"></head><body><picture><source srcset="small.png 400w, full.png 2400w"><img src="fallback.png" aria-hidden="true"></picture></body>',
    "https://www.nnn.ed.nico/material",
  );
  expect(result.assets).toEqual(["https://www.nnn.ed.nico/pages/full.png"]);
});
it("does not mistake CSS font and filter resources for document pages", () => {
  const result = extractHtml(
    "<style>@font-face {src:url(font.woff2)} .text {filter:url(#shadow);background-image:url(page.png)}</style><article>Text</article>",
    "https://www.nnn.ed.nico/material",
  );
  expect(result.assets).toEqual(["https://www.nnn.ed.nico/page.png"]);
});
it("refuses interactive pagination instead of assuming the first page is all the text", () => {
  expect(() =>
    extractHtml(
      "<main>First page</main><button>次のページ</button>",
      "https://www.nnn.ed.nico/material",
    ),
  ).toThrow("later pages are not omitted");
});

it("retains explicit next-page links even when navigation UI is excluded", () => {
  const result = extractHtml(
    '<main>First page</main><nav><a rel="next" href="?page=2">Next page</a></nav>',
    "https://www.nnn.ed.nico/material",
  );
  expect(result.text).toBe("First page");
  expect(result.assets).toEqual(["https://www.nnn.ed.nico/material?page=2"]);
});

it("keeps head noscript analytics inert while collecting every signed lecture image", () => {
  const images = Array.from(
    { length: 10 },
    (_, i) =>
      `https://cdn-private.nnn.ed.nico/materials/page-${i + 1}.png?Policy=fixture&Signature=fixture&Key-Pair-Id=fixture`,
  );
  const result = extractHtml(
    `<!DOCTYPE html><html><head>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <script src="https://cdnjs.cloudflare.com/mathjax.js"></script>
    <noscript><iframe src="//www.googletagmanager.com/ns.html?id=fixture" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>
    </head><body><div class="book-header"><h1>Lecture materials</h1></div>
    <div class="main-content"><p>Introduction</p><div class="slides-images">${images.map((url) => `<img src="${url.replaceAll("&", "&amp;")}">`).join("")}</div><p>Final paragraph</p></div></body></html>`,
    "https://www.nnn.ed.nico/contents/courses/1/references",
  );
  expect(result.assets).toEqual(images);
  expect(result.text).toContain("Lecture materials");
  expect(result.text).toContain("Final paragraph");
  expect(result.text).not.toContain("googletagmanager");
});
it("keeps mixed-case noscript and body fallbacks out of attachment discovery", () => {
  const result = extractHtml(
    '<!doctype html><head><NOSCRIPT class="fallback"><iframe src="https://analytics.example/hidden"></iframe></NOSCRIPT></head><body><main>Complete material</main><noscript><iframe src="https://analytics.example/second"></iframe></noscript><iframe src="/real-attachment"></iframe></body>',
    "https://www.nnn.ed.nico/reference",
  );
  expect(result.assets).toEqual(["https://www.nnn.ed.nico/real-attachment"]);
  expect(result.text).toBe("Complete material");
});
it("shows only the origin of an unsupported source without exposing its access parameters", () => {
  let message = "";
  try {
    extractHtml(
      '<main>Text</main><iframe src="https://external.example/material?token=private-value"></iframe>',
      "https://www.nnn.ed.nico/reference",
    );
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).toContain("https://external.example");
  expect(message).not.toContain("private-value");
});
