import { describe, expect, it } from "vitest";
import { StudyTools, definitions } from "../src/ai/agent";
import {
  indexedPassages,
  linesOf,
  numbered,
  parseCitations,
  splitCitations,
} from "../src/ai/citations";

const note = {
  id: "note-1",
  title: "質量",
  course: "自然",
  sourceUrl: "https://example.org/",
  updatedAt: 1,
  body: "序章\r\n\r\n質量の単位\n1 kilogram\n",
};
const library = {
  notes: [note, { ...note, id: "old", archivedAt: 1 }],
  pinned: ["note-1"],
  focus: { label: "開講", noteIds: [note.id] },
};
const tools = new StudyTools(library);
const signal = new AbortController().signal;

describe("line coordinates", () => {
  it("retains blank lines, trailing LF, CRLF and wrapped transcript coordinates", () => {
    expect(linesOf(note.body)).toEqual([
      "序章",
      "",
      "質量の単位",
      "1 kilogram",
      "",
    ]);
    expect(indexedPassages("あ\r\n\n1234567\n世", 4)).toEqual([
      { text: "あ\n", startLine: 1, endLine: 2 },
      { text: "1234", startLine: 3, endLine: 3 },
      { text: "567", startLine: 3, endLine: 3 },
      { text: "世", startLine: 4, endLine: 4 },
    ]);
    expect(numbered(indexedPassages(note.body)[0])).toBe(
      "L1: 序章\nL2: \nL3: 質量の単位\nL4: 1 kilogram\nL5: ",
    );
  });
  it("resolves aliases, ids and colons against the source snapshot", () => {
    const citations = parseCitations(
      "[S1 L3-L4] [note-1 L3] [S1:4-5] [S1 L3-L4]",
      tools.materials,
    );
    expect(citations).toHaveLength(3);
    expect(citations[0]).toEqual({
      ref: "S1",
      noteId: note.id,
      title: note.title,
      course: note.course,
      startLine: 3,
      endLine: 4,
      excerpt: "質量の単位\n1 kilogram",
      sourceUrl: note.sourceUrl,
      verified: true,
    });
    expect(citations[1]).toMatchObject({
      verified: true,
      startLine: 3,
      endLine: 3,
    });
    // The trailing blank line L5 is trimmed from the checked range.
    expect(citations[2]).toMatchObject({
      verified: true,
      startLine: 4,
      endLine: 4,
      excerpt: "1 kilogram",
    });
  });
  it("clamps but never verifies bad, bare, unknown or unseen ranges", () => {
    const bad = parseCitations(
      "[S1:0-1] [S1:4-90] [S1 L4-L3] [S2 L3] [S1] [S1:2-4]",
      tools.materials,
      [
        { noteId: note.id, startLine: 2, endLine: 2 },
        { noteId: note.id, startLine: 4, endLine: 4 },
      ],
    );
    expect(bad).toHaveLength(6);
    expect(bad.every((c) => !c.verified && !c.excerpt)).toBe(true);
    expect(bad.map((c) => [c.startLine, c.endLine])).toEqual([
      [1, 1],
      [4, 5],
      [4, 4],
      [0, 0],
      [1, 1],
      [2, 4],
    ]);
  });
});

describe("blank lines in a cited range", () => {
  it("trims blank edges and does not require reading inner blank lines", () => {
    const citations = parseCitations(
      "[S1 L4-L5] [S1 L1-L3] [S1 L2-L3]",
      tools.materials,
      [
        { noteId: note.id, startLine: 1, endLine: 1 },
        { noteId: note.id, startLine: 3, endLine: 4 },
      ],
    );
    expect(
      citations.map((c) => [c.startLine, c.endLine, c.verified, c.excerpt]),
    ).toEqual([
      [4, 4, true, "1 kilogram"],
      [1, 3, true, "序章\n\n質量の単位"],
      [3, 3, true, "質量の単位"],
    ]);
    // A range of nothing but blank lines is never a checked citation.
    expect(
      parseCitations("[S1 L2]", tools.materials, [
        { noteId: note.id, startLine: 1, endLine: 1 },
      ])[0].verified,
    ).toBe(false);
  });
  it("keeps the hit offset of a one-line transcript cited with its trailing newline", () => {
    const body = "あ".repeat(5000) + "要点" + "\n";
    const m = new StudyTools({
      notes: [{ ...note, id: "t", body }],
      pinned: [],
    }).materials;
    const [c] = parseCitations("[S1 L1-L2]", m, [
      { noteId: "t", startLine: 1, endLine: 1, offset: 4990 },
    ]);
    expect(c).toMatchObject({ verified: true, startLine: 1, endLine: 1 });
    expect(c.excerpt.startsWith("ああああああああああ要点")).toBe(true);
  });
});

describe("compound citation markers", () => {
  it("splits lists of ranges in one bracket into single markers", () => {
    expect(splitCitations("同意です[S2 L2, L9]。")).toBe(
      "同意です[S2 L2][S2 L9]。",
    );
    expect(splitCitations("[S1 L5-L7、L9–L10; S2: 3]")).toBe(
      "[S1 L5-L7][S1 L9-L10][S2 L3]",
    );
    expect(splitCitations("[S1, S2 L4]")).toBe("[S1][S2 L4]");
    // Not entirely citations: left as written.
    for (const text of ["[a, b]", "[S1 L2, see below]", "[L3, L4]", "[S1 L2]"])
      expect(splitCitations(text)).toBe(text);
  });
  it("parses and verifies every range of a compound marker", () => {
    const citations = parseCitations(
      "[S1 L3, L4] [S1 L1; L9]",
      tools.materials,
      [{ noteId: note.id, startLine: 1, endLine: 4 }],
    );
    expect(citations.map((c) => [c.startLine, c.endLine, c.verified])).toEqual([
      [3, 3, true],
      [4, 4, true],
      [1, 1, true],
      [5, 5, false],
    ]);
  });
});

describe("study tools", () => {
  it("exports closed schemas and only lists active material metadata", async () => {
    expect(definitions).toHaveLength(4);
    for (const d of definitions)
      expect(d.parameters).toMatchObject({
        type: "object",
        additionalProperties: false,
      });
    const { text, ranges } = await tools.execute("list_materials", {}, signal);
    expect(JSON.parse(text)).toEqual({
      noteId: note.id,
      title: note.title,
      ref: "S1",
      course: note.course,
      lineCount: 5,
      pinned: true,
      open: true,
    });
    expect(ranges).toEqual([]);
    expect(
      (await tools.execute("list_materials", { offset: 1 }, signal)).text,
    ).toBe("");
  });
  it.each([
    ["ＫＩＬＯＧＲＡＭ", false, 4],
    ["質量は何で測る", false, 3],
    ["^1.*gram$", true, 4],
  ] as const)("finds %s on the right line", async (query, regex, n) => {
    const result = await tools.execute(
      "search_materials",
      { query, regex },
      signal,
    );
    expect(result.text).toContain(`L${n}: `);
    expect(result.ranges[0]).toEqual({
      noteId: note.id,
      startLine: n,
      endLine: n,
    });
  });
  it("uses the same coordinates for the open tab and an explicit read", async () => {
    const args = { startLine: 2, endLine: 3 };
    const preview = await tools.execute("get_open_page", args, signal);
    const read = await tools.execute(
      "read_material",
      { noteId: note.id, ...args },
      signal,
    );
    expect(preview.text).toContain("開講");
    expect(preview.text).toContain(read.text);
    expect(read.text).toContain("L2: \nL3: 質量の単位\n");
    expect(read.ranges).toEqual([{ noteId: note.id, ...args }]);
    expect(read.ranges).toEqual(preview.ranges);
  });
  it("rejects invalid calls and never exceeds the output limit", async () => {
    for (const [name, args] of [
      ["constructor", {}],
      ["read_material", { noteId: "old" }],
      ["read_material", { noteId: note.id, startLine: 0 }],
      ["search_materials", { query: "(a+)+", regex: true }],
    ] as const) {
      expect((await tools.execute(name, args, signal)).error).toBeTruthy();
    }
    const big = new StudyTools({
      notes: [{ ...note, body: "a".repeat(10000) + "質量です" }],
    });
    const result = await big.execute(
      "read_material",
      { noteId: note.id },
      signal,
      240,
    );
    expect(result.text.length).toBeLessThanOrEqual(240);
    expect(result.truncated).toBe(true);
    const matches = await big.execute(
      "search_materials",
      { query: "質量です" },
      signal,
    );
    expect(matches.text).toContain("質量です");
    expect(
      parseCitations("[S1 L1]", big.materials, matches.ranges)[0].excerpt,
    ).toContain("質量です");
  });
});
