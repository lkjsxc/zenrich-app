import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  recognize: vi.fn(),
  close: vi.fn(),
  pages: [] as string[],
  imagePages: [] as number[],
  destroyed: vi.fn(),
  render: vi.fn(),
}));
vi.mock("../src/core/ocr", () => ({
  createOcr: async () => ({ recognize: mocks.recognize, close: mocks.close }),
}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  OPS: {
    paintImageXObject: 85,
    paintInlineImageXObject: 86,
    paintImageMaskXObject: 83,
    paintImageXObjectRepeat: 88,
  },
  getDocument: () => ({
    destroy: mocks.destroyed,
    promise: Promise.resolve({
      numPages: mocks.pages.length,
      getPage: async (i: number) => ({
        getOperatorList: async () => ({
          fnArray: mocks.imagePages.includes(i) ? [85] : [],
        }),
        getTextContent: async () => ({
          items: [{ str: mocks.pages[i - 1], hasEOL: true }],
        }),
        getViewport: () => ({ width: 600, height: 800 }),
        render: () => ({ promise: mocks.render() }),
        cleanup: () => {},
      }),
    }),
  }),
}));
import { JSDOM } from "jsdom";
import { strToU8, zipSync } from "fflate";
import { extractDocument, importDocument } from "../src/core/documents";
import { svgSize } from "../src/core/svg-picture";
import { db } from "../src/core/db";
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.imagePages = [];
  await db.notes.clear();
  mocks.recognize.mockResolvedValue("日本語の資料と English text");
  mocks.render.mockResolvedValue(undefined);
  vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0 }) });
});
afterEach(() => vi.unstubAllGlobals());
describe("local document extraction", () => {
  it("extracts text pages and OCRs scanned pages in order", async () => {
    mocks.pages = ["A real text layer with enough content to avoid OCR.", ""];
    const n = await importDocument(new File(["pdf"], "lecture.pdf"), {
      course: "Course A",
      sourceUrl: "https://example.org/slides",
    });
    expect(n.body).toContain("Machine-extracted text (OCR).");
    expect(n.body).toContain("## Page 1\n");
    expect(n.body).toContain("## Page 2 · OCR");
    expect(n.body).toContain("日本語の資料");
    expect(n.course).toBe("Course A");
    expect(mocks.recognize).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.destroyed).toHaveBeenCalled();
  });
  it("supports OCR of every page even when captions create a text layer", async () => {
    mocks.pages = ["A caption but the real diagram text is a scanned image"];
    const body = await extractDocument(new File(["pdf"], "diagram.pdf"), {
      ocr: "always",
    });
    expect(body).toContain("OCR");
    expect(mocks.recognize).toHaveBeenCalledTimes(1);
  });
  it("does not save partial documents after cancellation or empty extraction", async () => {
    mocks.pages = [""];
    const controller = new AbortController();
    mocks.recognize.mockImplementation(async () => {
      controller.abort();
      return "partial text";
    });
    await expect(
      importDocument(new File(["pdf"], "scan.pdf"), {
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(await db.notes.count()).toBe(0);
    mocks.recognize.mockResolvedValue("");
    await expect(importDocument(new File(["pdf"], "scan.pdf"))).rejects.toThrow(
      "No readable text",
    );
  });
  it("marks a page without readable text when gaps are allowed, but not a whole file", async () => {
    mocks.pages = ["A real text layer with enough content to avoid OCR.", ""];
    mocks.imagePages = [2];
    mocks.recognize.mockResolvedValue("");
    const file = new File(["pdf"], "slides.pdf");
    await expect(extractDocument(file)).rejects.toThrow("page 2/2");
    const body = await extractDocument(file, { gaps: true });
    expect(body).toContain("A real text layer");
    expect(body).toContain("[No readable text on this page.]");
    mocks.pages = [""];
    mocks.imagePages = [1];
    await expect(extractDocument(file, { gaps: true })).rejects.toThrow(
      "No readable text was found",
    );
  });
  it("keeps an OCR review label on saved image text", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({
      width: 100,
      height: 100,
      close() {},
    }));
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ fillRect() {}, drawImage() {} }),
      }),
    });
    const n = await importDocument(new File(["image"], "scan.png"));
    expect((await db.notes.get(n.id))?.body).toMatch(
      /^Machine-extracted text \(OCR\)\./,
    );
    expect(n.body).toContain("日本語の資料");
    const gif = await importDocument(new File(["GIF89a"], "figure.gif"));
    expect(gif.body).toContain("日本語の資料");
  });
  it("reads a GIF inside a Word handout like one on its own", async () => {
    vi.stubGlobal("DOMParser", new JSDOM().window.DOMParser);
    vi.stubGlobal("createImageBitmap", async () => ({
      width: 100,
      height: 100,
      close() {},
    }));
    vi.stubGlobal("document", {
      createElement: () => ({
        getContext: () => ({ fillRect() {}, drawImage() {} }),
      }),
    });
    const file = zipSync({
      "word/document.xml": strToU8(
        '<w:document xmlns:w="word"><w:p><w:r><w:t>講義の本文</w:t></w:r></w:p></w:document>',
      ),
      "word/_rels/document.xml.rels": strToU8(
        '<Relationships><Relationship Id="r1" Type="x/image" Target="media/image1.gif"/></Relationships>',
      ),
      "word/media/image1.gif": strToU8("GIF89a"),
    });
    const body = await extractDocument(
      new File([new Uint8Array(file)], "handout.docx"),
    );
    expect(body).toContain("講義の本文");
    expect(body).toContain("日本語の資料");
  });
  describe("SVG pictures", () => {
    const drawn: string[] = [];
    const svg = (body: string, attributes = 'viewBox="0 0 200 100"') =>
      `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;
    beforeEach(() => {
      drawn.length = 0;
      const { window } = new JSDOM();
      vi.stubGlobal("DOMParser", window.DOMParser);
      vi.stubGlobal("XMLSerializer", window.XMLSerializer);
      vi.stubGlobal(
        "Image",
        class {
          onload = () => {};
          set src(value: string) {
            drawn.push(decodeURIComponent(value.split(",")[1]));
            queueMicrotask(() => this.onload());
          }
        },
      );
      vi.stubGlobal("document", {
        createElement: () => ({
          getContext: () => ({
            fillRect() {},
            drawImage() {},
            getImageData: () => ({ data: new Uint8ClampedArray(80) }),
          }),
        }),
      });
    });
    it("reads written text and outlined lettering", async () => {
      const body = await extractDocument(
        new File(
          [
            svg(
              "<text>光合成の<tspan>しくみ</tspan></text><foreignObject><p>葉緑体</p></foreignObject>",
            ),
          ],
          "figure.svg",
        ),
      );
      expect(body).toContain("光合成のしくみ\n葉緑体");
      expect(body).toContain("日本語の資料");
      // Drawn large enough to read, without the part WebKit cannot return.
      expect(drawn[0]).toContain('width="800" height="400"');
      expect(drawn[0]).not.toContain("foreignObject");
    });
    it("keeps written text when OCR sees none, and reports a wordless drawing", async () => {
      mocks.recognize.mockResolvedValue("");
      expect(
        await extractDocument(
          new File([svg("<text>x = 3</text>")], "figure.svg"),
        ),
      ).toContain("x = 3");
      await expect(
        extractDocument(new File([svg("<path/>")], "drawing.svg")),
      ).rejects.toThrow(/^No readable text/);
      await expect(
        extractDocument(new File(["<svg><text>"], "broken.svg")),
      ).rejects.toThrow("damaged");
    });
    it("reads one inside a Word handout", async () => {
      const file = zipSync({
        "word/document.xml": strToU8(
          '<w:document xmlns:w="word"><w:p><w:r><w:t>講義の本文</w:t></w:r></w:p></w:document>',
        ),
        "word/_rels/document.xml.rels": strToU8(
          '<Relationships><Relationship Id="r1" Type="x/image" Target="media/image1.svg"/></Relationships>',
        ),
        "word/media/image1.svg": strToU8(svg("<text>図の説明</text>")),
      });
      const body = await extractDocument(
        new File([new Uint8Array(file)], "handout.docx"),
      );
      expect(body).toContain("講義の本文");
      expect(body).toContain("図の説明");
    });
    it("chooses a size that suits OCR and a canvas", () => {
      const size = (attributes: string) => {
        const { drawnWidth, drawnHeight } = svgSize(
          new DOMParser().parseFromString(svg("", attributes), "image/svg+xml")
            .documentElement,
        );
        return [drawnWidth, drawnHeight];
      };
      expect(size('width="10cm" viewBox="0 0 100 50"')).toEqual([1512, 756]);
      expect(size('width="2000" height="1000"')).toEqual([2000, 1000]);
      expect(size('width="100%"')).toEqual([1200, 600]);
      expect(size('viewBox="0 0 100000 100000"')).toEqual([4000, 4000]);
    });
  });
  it("retains subtitle contents and rejects unsupported formats", async () => {
    const n = await importDocument(
      new File(["WEBVTT\n\n00:00.000 --> 00:01.000\nHello"], "audio.vtt"),
    );
    expect(n.kind).toBe("transcript");
    expect(n.body).toContain("00:00.000");
    await expect(
      importDocument(new File(["binary"], "file.exe")),
    ).rejects.toThrow("Choose a PDF");
  });
});

it("reads the final PDF page and OCRs mixed text/image pages without losing embedded text", async () => {
  mocks.pages = [
    "Native heading long enough to have skipped OCR before",
    "Final PDF page sentinel, including every trailing sentence.",
  ];
  mocks.imagePages = [1];
  mocks.recognize.mockResolvedValue("Text inside the diagram");
  const body = await extractDocument(new File(["%PDF-test"], "download"));
  expect(body).toContain(mocks.pages[0]);
  expect(body).toContain("Text inside the diagram");
  expect(body).toContain(mocks.pages[1]);
  expect(mocks.recognize).toHaveBeenCalledTimes(1);
});
it("does not save the first page when a later scanned page cannot be read", async () => {
  mocks.pages = ["This is a readable first page with enough text.", ""];
  mocks.imagePages = [2];
  mocks.recognize.mockResolvedValue("");
  await expect(importDocument(new File(["%PDF"], "file.pdf"))).rejects.toThrow(
    "page 2/2",
  );
  expect(await db.notes.count()).toBe(0);
});
it("tiles a long screenshot at original resolution and retains its bottom text", async () => {
  vi.stubGlobal("createImageBitmap", async () => ({
    width: 1000,
    height: 6000,
    close() {},
  }));
  const draw = vi.fn();
  vi.stubGlobal("document", {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({ fillRect() {}, drawImage: draw }),
    }),
  });
  mocks.recognize
    .mockResolvedValueOnce("Top text")
    .mockResolvedValueOnce("Middle text")
    .mockResolvedValueOnce("Later text")
    .mockResolvedValueOnce("BOTTOM SENTINEL");
  const body = await extractDocument(new File(["image"], "long.png"));
  expect(body).toContain("Top text");
  expect(body).toContain("BOTTOM SENTINEL");
  expect(body).toContain("Image region 4/4");
  expect(draw.mock.calls[3].slice(1)).toEqual([
    0, 5520, 1000, 480, 0, 0, 1000, 480,
  ]);
});
it("labels native OCR output as machine text too", async () => {
  mocks.pages = [""];
  mocks.imagePages = [1];
  const body = await extractDocument(new File(["pdf"], "native.pdf"), {
    recognize: async () => "Native OCR evidence",
  });
  expect(body).toMatch(/^Machine-extracted text/);
  expect(mocks.recognize).not.toHaveBeenCalled();
});

it("does not accept a native heading when OCR of the rest of a mixed page failed", async () => {
  mocks.pages = ["This heading has a text layer, but the body is a scan"];
  mocks.imagePages = [1];
  mocks.recognize.mockResolvedValue("");
  await expect(importDocument(new File(["pdf"], "mixed.pdf"))).rejects.toThrow(
    "page 1/1",
  );
  expect(await db.notes.count()).toBe(0);
});

it("rejects an unreadable later image region while allowing genuinely blank margins", async () => {
  vi.stubGlobal("createImageBitmap", async () => ({
    width: 1000,
    height: 3000,
    close() {},
  }));
  let dark = true;
  vi.stubGlobal("document", {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        fillRect() {},
        drawImage() {},
        getImageData: () => ({
          data: new Uint8ClampedArray(80).fill(dark ? 0 : 255),
        }),
      }),
    }),
  });
  mocks.recognize
    .mockResolvedValueOnce("Readable first part")
    .mockResolvedValueOnce("");
  await expect(
    importDocument(new File(["image"], "partial.png")),
  ).rejects.toThrow("region 2/2");
  expect(await db.notes.count()).toBe(0);
  dark = false;
  mocks.recognize
    .mockResolvedValueOnce("Readable first part")
    .mockResolvedValueOnce("");
  expect(
    await extractDocument(new File(["image"], "blank-margin.png")),
  ).toContain("Blank image region");
});
