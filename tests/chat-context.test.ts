import { describe, expect, it } from "vitest";
import { chatContext, passages, type ChatNote } from "../src/ai/chat";
import { studyPlace } from "../src/ai/useChatFocus";

const note = (id: string, title: string, body: string): ChatNote => ({
  id,
  title,
  body,
  sourceUrl: "",
  course: "物理学",
  updatedAt: 0,
});
const lecture = note(
  "lec",
  "01. ガイダンス · Transcript",
  "物理学は自然現象を基本法則と数学で説明する学問です。\n実験で仮説を検証します。",
);
const handout = note(
  "hand",
  "01. ガイダンス · Lecture materials · Image 1 of 2",
  "SI単位系では質量の単位はキログラムです。",
);
const other = note("other", "倫理 · 講演", "他人の個性を尊重する。");
const notes = [lecture, handout, other];

describe("automatic chat context", () => {
  it("finds the matching passages without any selection", () => {
    const c = chatContext({
      message: "質量の単位は？",
      history: [],
      notes,
      budget: 12000,
    });
    expect(c.sources.map((s) => s.id)).toContain("hand");
    expect(c.sources.find((s) => s.id === "hand")).toMatchObject({
      why: "search",
      label: "S1",
    });
    expect(c.prompt).toContain("キログラム");
    expect(c.steps.at(-1)).toMatch(/^Searched 3 Library pages: \d+ matching/);
  });
  it("reads the open lecture whole for a question about this lecture", () => {
    const c = chatContext({
      message: "この講義を要約して",
      history: [],
      notes,
      focus: { label: "物理学 · 01. ガイダンス", noteIds: ["lec", "hand"] },
      budget: 12000,
    });
    expect(c.sources.slice(0, 2)).toEqual([
      expect.objectContaining({ id: "lec", whole: true, why: "open page" }),
      expect.objectContaining({ id: "hand", whole: true, why: "open page" }),
    ]);
    expect(c.steps).toContain(
      "Looked at the open page: 物理学 · 01. ガイダンス (2 of 2 pages read in full).",
    );
  });
  it("says when the open lecture is not collected yet", () => {
    const c = chatContext({
      message: "要約",
      history: [],
      notes,
      focus: { label: "Course · Ch 3", noteIds: [] },
      budget: 12000,
    });
    expect(c.steps[0]).toBe(
      "Open page: Course · Ch 3. Its lecture is not in Library yet.",
    );
  });
  it("always sends pinned pages and keeps every request within budget", () => {
    const long = note("long", "Long", "関係ない文章です。\n".repeat(4000));
    const c = chatContext({
      message: "個性",
      history: Array.from(
        { length: 30 },
        (_, i) =>
          ({
            role: i % 2 ? "assistant" : "user",
            text: "話".repeat(400),
          }) as const,
      ),
      notes: [...notes, long],
      pinned: ["other"],
      budget: 6000,
    });
    expect(c.prompt.length).toBeLessThanOrEqual(6000);
    expect(c.error).toBe("");
    expect(c.sources[0]).toMatchObject({
      id: "other",
      why: "pinned",
      whole: true,
    });
    // Old turns give way first: history stays within a quarter of the budget.
    expect(
      c.prompt.split("Student's new message:")[0].length,
    ).toBeLessThanOrEqual(1600);
  });
  it("answers as general guidance on an empty Library", () => {
    const c = chatContext({
      message: "Hi",
      history: [],
      notes: [],
      budget: 12000,
    });
    expect(c.sources).toEqual([]);
    expect(c.prompt).toContain("No matching material");
    expect(c.steps).toEqual(["Library is empty, so this is general guidance."]);
  });
  it("splits long pages into passages", () => {
    expect(passages("a".repeat(2000), 900).map((p) => p.length)).toEqual([
      900, 900, 200,
    ]);
  });
  it("reads the course and chapter from a Study address", () => {
    expect(
      studyPlace("https://www.nnn.ed.nico/courses/12/chapters/34/movie/5"),
    ).toEqual({ course: "12", chapter: "34" });
    expect(studyPlace("https://www.nnn.ed.nico/home")).toBeUndefined();
  });
});
