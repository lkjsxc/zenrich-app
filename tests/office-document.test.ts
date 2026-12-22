import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { strToU8, zipSync } from "fflate";
import { extractOffice } from "../src/core/office-document";
const packageFile = (files: Record<string, string>, name = "document.zip") =>
  new File(
    [
      new Uint8Array(
        zipSync(
          Object.fromEntries(
            Object.entries(files).map(([k, v]) => [k, strToU8(v)]),
          ),
        ),
      ),
    ],
    name,
  );
const rels = (items: [string, string, string][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
const options = () => ({
  signal: new AbortController().signal,
  progress: vi.fn(),
  recognize: vi.fn(async () => "Embedded image tail text"),
});
beforeEach(() => vi.stubGlobal("DOMParser", new JSDOM().window.DOMParser));
afterEach(() => vi.unstubAllGlobals());

it("extracts the entire Word body, tables, footnotes and embedded images", async () => {
  const body = await extractOffice(
    packageFile({
      "word/document.xml":
        '<w:document xmlns:w="word"><w:body><w:p><w:r><w:t>First paragraph</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cell B</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>FINAL WORD SENTINEL</w:t></w:r></w:p></w:body></w:document>',
      "word/_rels/document.xml.rels": rels([
        ["r1", "footnotes", "footnotes.xml"],
        ["r2", "image", "media/diagram.png"],
      ]),
      "word/footnotes.xml":
        '<w:footnotes xmlns:w="word"><w:footnote><w:p><w:r><w:t>Final footnote</w:t></w:r></w:p></w:footnote></w:footnotes>',
      "word/media/diagram.png": "mock image",
    }),
    options(),
  );
  expect(body).toContain("First paragraph");
  expect(body).toContain("Cell B");
  expect(body).toContain("FINAL WORD SENTINEL");
  expect(body).toContain("Final footnote");
  expect(body).toContain("Embedded image tail text");
});
it("uses presentation order even when slide filenames disagree, including speaker notes", async () => {
  const slide = (text: string) =>
    `<p:sld xmlns:p="presentation" xmlns:a="drawing"><p:sp><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sp></p:sld>`;
  const body = await extractOffice(
    packageFile({
      "ppt/presentation.xml":
        '<p:presentation xmlns:p="presentation" xmlns:r="relationships"><p:sldIdLst><p:sldId id="300" r:id="last"/><p:sldId id="301" r:id="first"/></p:sldIdLst></p:presentation>',
      "ppt/_rels/presentation.xml.rels": rels([
        ["first", "slide", "slides/slide1.xml"],
        ["last", "slide", "slides/slide20.xml"],
      ]),
      "ppt/slides/slide1.xml": slide("FINAL SLIDE SENTINEL"),
      "ppt/slides/slide20.xml": slide("Opening slide"),
      "ppt/slides/_rels/slide1.xml.rels": rels([
        ["n", "notesSlide", "../notesSlides/notesSlide1.xml"],
      ]),
      "ppt/notesSlides/notesSlide1.xml": slide("Last speaker note"),
    }),
    options(),
  );
  expect(body.indexOf("Opening slide")).toBeLessThan(
    body.indexOf("FINAL SLIDE SENTINEL"),
  );
  expect(body).toContain("Slide 2/2");
  expect(body).toContain("Last speaker note");
});
it("reads every sheet and final cell with shared strings, inline strings and formula values", async () => {
  const body = await extractOffice(
    packageFile({
      "xl/workbook.xml":
        '<workbook xmlns:r="relationships"><sheets><sheet name="First" r:id="a"/><sheet name="Last" state="hidden" r:id="b"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": rels([
        ["a", "worksheet", "worksheets/first.xml"],
        ["b", "worksheet", "worksheets/last.xml"],
        ["s", "sharedStrings", "sharedStrings.xml"],
      ]),
      "xl/sharedStrings.xml": "<sst><si><t>Shared label</t></si></sst>",
      "xl/worksheets/first.xml":
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>',
      "xl/worksheets/last.xml":
        '<worksheet><sheetData><row r="1000"><c r="A1000" t="inlineStr"><is><t>FINAL CELL SENTINEL</t></is></c><c r="B1000"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>',
    }),
    options(),
  );
  expect(body).toContain("Shared label");
  expect(body).toContain("Sheet 2/2 · Last");
  expect(body).toContain("A1000: FINAL CELL SENTINEL");
  expect(body).toContain("B1000: 3 [formula: 1+2");
});
it.each(["text", "presentation", "spreadsheet"])(
  "reads all %s content in OpenDocument packages",
  async (type) => {
    const content =
      type === "text"
        ? "<text:p>First paragraph</text:p><text:p>LAST ODF SENTINEL</text:p>"
        : type === "presentation"
          ? '<draw:page draw:name="First"><text:p>First slide</text:p></draw:page><draw:page draw:name="Last"><text:p>LAST ODF SENTINEL</text:p></draw:page>'
          : '<table:table table:name="First"><table:table-row><table:table-cell><text:p>First sheet</text:p></table:table-cell></table:table-row></table:table><table:table table:name="Last"><table:table-row><table:table-cell><text:p>LAST ODF SENTINEL</text:p></table:table-cell></table:table-row></table:table>';
    const body = await extractOffice(
      packageFile({
        mimetype: `application/vnd.oasis.opendocument.${type}`,
        "content.xml": `<office:document-content xmlns:office="office" xmlns:text="text" xmlns:draw="draw" xmlns:table="table"><office:body><office:${type}>${content}</office:${type}></office:body></office:document-content>`,
      }),
      options(),
    );
    expect(body).toContain("LAST ODF SENTINEL");
    if (type !== "text") expect(body).toContain("2/2");
  },
);
it("keeps furigana after the word it reads instead of inside the sentence", async () => {
  const word = await extractOffice(
    packageFile({
      "word/document.xml":
        '<w:document xmlns:w="word"><w:body><w:p><w:r><w:t>明日は</w:t></w:r><w:r><w:ruby><w:rubyPr/><w:rt><w:r><w:t>とうきょう</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>東京</w:t></w:r></w:rubyBase></w:ruby></w:r><w:r><w:t>へ行く。</w:t></w:r></w:p></w:body></w:document>',
    }),
    options(),
  );
  expect(word).toContain("明日は東京(とうきょう)へ行く。");
  const odt = await extractOffice(
    packageFile({
      mimetype: "application/vnd.oasis.opendocument.text",
      "content.xml":
        '<office:document-content xmlns:office="office" xmlns:text="text"><office:body><office:text><text:p>明日は<text:ruby><text:ruby-base>東京</text:ruby-base><text:ruby-text>とうきょう</text:ruby-text></text:ruby>へ行く。</text:p></office:text></office:body></office:document-content>',
    }),
    options(),
  );
  expect(odt).toContain("明日は東京(とうきょう)へ行く。");
});
it("stops on missing later parts, embedded legacy objects and aborted extraction", async () => {
  const files = {
    "word/document.xml":
      '<w:document xmlns:w="word"><w:p><w:r><w:t>Readable introduction</w:t></w:r></w:p></w:document>',
    "word/_rels/document.xml.rels": rels([
      ["missing", "footnotes", "footnotes.xml"],
    ]),
  };
  await expect(extractOffice(packageFile(files), options())).rejects.toThrow(
    "Missing document part",
  );
  files["word/_rels/document.xml.rels"] = rels([
    ["legacy", "oleObject", "embedded.bin"],
  ]);
  await expect(extractOffice(packageFile(files), options())).rejects.toThrow(
    "unsupported embedded",
  );
  const controller = new AbortController();
  controller.abort();
  await expect(
    extractOffice(packageFile(files), {
      ...options(),
      signal: controller.signal,
    }),
  ).rejects.toThrow();
});
