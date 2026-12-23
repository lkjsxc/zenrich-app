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
    expect(splitCitations("[S8 L1:L3]")).toBe("[S8 L1-L3]");
    expect(splitCitations("[S8 L1:L3, L7]")).toBe("[S8 L1-L3][S8 L7]");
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

  const page = (id: string, course: string, title: string, body: string) => ({
    ...note,
    id,
    course,
    title,
    body,
  });
  const shelf = {
    notes: [
      page("bio", "生物", "光合成", "ルビスコは酵素です。\n次回は呼吸です。"),
      page(
        "eco",
        "経済",
        "需要",
        "今日は講義で需要について話します。\n弾力性の講義です。\n弾力性は変化の比です。",
      ),
      page("rep", "経済", "レポート課題", "1. テーマ\n弾力性を論じる。"),
    ],
    focus: { label: "経済 · 需要", noteIds: ["eco"] },
  };
  it("takes a ref in place of an id and lists the open page and its course first", async () => {
    const t = new StudyTools(shelf);
    const { text } = await t.execute("list_materials", {}, signal);
    expect(
      text
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l).ref),
    ).toEqual(["S2", "S3", "S1"]);
    const read = await t.execute("read_material", { noteId: "s1" }, signal);
    expect(read.ranges).toEqual([{ noteId: "bio", startLine: 1, endLine: 2 }]);
    expect(t.openLabel).toBe('The student has "経済 · 需要" open.');
    expect(
      new StudyTools({ ...shelf, focus: { label: "x", noteIds: [] } })
        .openLabel,
    ).toContain("not in the library yet");
  });
  it("ranks the topic above the words around it and groups lines by page", async () => {
    const t = new StudyTools(shelf);
    const { text, ranges } = await t.execute(
      "search_materials",
      { query: "弾力性について講義で" },
      signal,
    );
    expect(ranges[0].noteId).toBe("eco");
    expect(ranges.map((r) => r.startLine)).toContain(2);
    expect(text.match(/"ref":"S2"/g)).toHaveLength(1);
    // The page's name counts: this one never says レポート in its text.
    const named = await t.execute(
      "search_materials",
      { query: "レポート テーマ" },
      signal,
    );
    expect(named.ranges[0]).toMatchObject({ noteId: "rep", startLine: 1 });
  });
  it("reports no match for a word that only shares a fragment", async () => {
    const t = new StudyTools({
      notes: [page("d", "統計", "相関", "データとグループの講義。")],
    });
    const r = await t.execute(
      "search_materials",
      { query: "量子コンピュータ" },
      signal,
    );
    expect(r).toMatchObject({ text: "No matching lines.", ranges: [] });
  });
  it("shows short pages whole only when a search spans several, for a small context", async () => {
    const page = (id: string, topic: string) => ({
      ...note,
      id,
      title: id,
      body: [
        topic,
        ...Array.from({ length: 9 }, (_, i) => `${i}`.repeat(60) + "。"),
        "六の終わり",
      ].join("\n"),
    });
    const search = async (notes: ReturnType<typeof page>[]) =>
      (
        await new StudyTools({ notes }, undefined, true).execute(
          "search_materials",
          { query: "葉緑体" },
          signal,
        )
      ).text;
    const one = page("a", "葉緑体の話");
    expect(await search([one])).not.toContain("六の終わり");
    const both = await search([one, page("b", "葉緑体の復習")]);
    expect(both.match(/六の終わり/g)).toHaveLength(2);
  });
  it("reads on from a match to the example after it, in whole sentences, for a small context", async () => {
    const lines = [
      "前の話題です。",
      ...Array.from(
        { length: 12 },
        (_, i) => `前置き${i}` + "あ".repeat(30) + "。",
      ),
      "弾力性とは変化の比です。",
      "値段が変わったときに",
      "どれだけ売れ方が",
      "変わるかを見ます。",
      "例えば喫茶店で値上げを",
      "したとします。",
      "売れる数は二割減りました。",
      ...Array.from(
        { length: 40 },
        (_, i) => `次の話題${i}` + "い".repeat(30) + "。",
      ),
    ];
    const run = async (compact: boolean, limit?: number) =>
      new StudyTools(
        { notes: [page("e", "経済", "需要", lines.join("\n"))] },
        undefined,
        compact,
      ).execute("search_materials", { query: "弾力性" }, signal, limit);
    const { text, ranges } = await run(true);
    expect(text).toContain("売れる数は二割減りました。");
    expect(text).not.toContain("前置き5");
    expect(text).not.toContain("次の話題15");
    expect(ranges).toHaveLength(1);
    expect(lines[ranges[0].endLine - 1]).toMatch(/。$/);
    expect(lines[ranges[0].startLine - 2]).toMatch(/。$/);
    // A tight limit still keeps the match itself.
    expect((await run(true, 160)).text).toContain("弾力性とは");
    // An outside model reads on by itself.
    expect((await run(false)).ranges).toEqual([
      { noteId: "e", startLine: 14, endLine: 14 },
    ]);
  });
  it("bounds what many matches grow to together", async () => {
    const body = Array.from({ length: 300 }, (_, i) =>
      i % 20 ? `説明${i}` + "う".repeat(40) + "。" : "弾力性の話です。",
    ).join("\n");
    const { text } = await new StudyTools(
      { notes: [page("m", "経済", "需要", body)] },
      undefined,
      true,
    ).execute("search_materials", { query: "弾力性" }, signal, 6000);
    expect(text.match(/弾力性の話/g)).toHaveLength(12);
    expect(text.length).toBeLessThan(3600);
  });
  it("finds an abbreviation among words the materials do not use", async () => {
    const memory = {
      ...note,
      id: "m",
      title: "記憶",
      body: "導入\n\n患者HMは手術を受けた",
    };
    const search = async (query: string, compact = false) =>
      new StudyTools({ notes: [memory] }, undefined, compact).execute(
        "search_materials",
        { query },
        signal,
      );
    expect((await search("HM hippocampus")).text).toContain("L3: 患者HM");
    const test = {
      ...note,
      id: "t",
      title: "検定",
      body: "相関係数\n\np値は確率です",
    };
    expect(
      (
        await new StudyTools({ notes: [test] }).execute(
          "search_materials",
          { query: "相関係数とp値" },
          signal,
        )
      ).text,
    ).toContain("L3: p値");
    expect((await search("hippocampus", true)).text).toMatch(
      /^No matching lines\. Search again .*language/,
    );
  });
  it("drops times and blank lines for a small context without moving coordinates", async () => {
    const body =
      "[00:00–00:09] 導入です。\n\n[00:09–01:20] 本題です。\n\n[01:20–02:00] まとめ。";
    const t = new StudyTools(
      { notes: [page("v", "統計", "動画", body)] },
      new Map(),
      true,
    );
    const all = await t.execute("read_material", { noteId: "S1" }, signal);
    expect(all.text.split("\n").slice(1)).toEqual([
      "L1: 導入です。",
      "L3: 本題です。",
      "L5: まとめ。",
      "",
    ]);
    expect(all.ranges).toEqual([{ noteId: "v", startLine: 1, endLine: 5 }]);
    const hit = await t.execute("search_materials", { query: "本題" }, signal);
    // One search can carry an answer: the lines around a hit come with it.
    expect(hit.text).toBe(all.text);
    expect(hit.ranges).toEqual([{ noteId: "v", startLine: 1, endLine: 5 }]);
    const wide = new StudyTools(
      {
        notes: [
          page(
            "w",
            "統計",
            "動画",
            "行\n".repeat(60) + "本題\n" + "後\n".repeat(60),
          ),
        ],
      },
      new Map(),
      true,
    );
    const near = await wide.execute(
      "read_material",
      { noteId: "S1", startLine: 61, endLine: 61 },
      signal,
    );
    expect(near.ranges[0]).toMatchObject({ startLine: 49, endLine: 73 });
  });
  it("stops a long read at a line boundary and says where to continue", async () => {
    const body = Array.from({ length: 40 }, (_, i) => `${i + 1}番目の行`).join(
      "\n",
    );
    const t = new StudyTools({ notes: [page("l", "統計", "長い", body)] });
    const first = await t.execute(
      "read_material",
      { noteId: "S1" },
      signal,
      300,
    );
    const end = first.ranges[0].endLine;
    expect(first.truncated).toBe(true);
    expect(first.text.length).toBeLessThanOrEqual(300);
    expect(first.text).toContain(`read from startLine ${end + 1}.`);
    const rest = await t.execute(
      "read_material",
      { noteId: "S1", startLine: end + 1 },
      signal,
    );
    expect(rest.text).toContain(`L${end + 1}: ${end + 1}番目の行`);
    expect(rest.ranges[0].endLine).toBe(40);
  });
});
