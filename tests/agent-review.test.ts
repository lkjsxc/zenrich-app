import { describe, expect, it } from "vitest";
import { StudyTools } from "../src/ai/agent";
import { claims, realign, support } from "../src/ai/agent/review";

const page = (id: string, title: string, lines: string[]) => ({
  id,
  title,
  course: "生物学",
  sourceUrl: "",
  updatedAt: 1,
  body: lines.join("\n"),
});
const { materials } = new StudyTools({
  notes: [
    page("a", "呼吸", [
      "[00:00–00:05] 呼吸はグルコースを分解してATPを取り出す反応です。",
      "",
      "[00:05–00:10] 電子伝達系はミトコンドリアの内膜にあります。ここで酸素が使われて水ができます。",
      "",
      "[00:10–00:15] 光合成と呼吸は使う酵素も場所も違います。",
    ]),
    page("b", "歴史", ["国会を1890年に開くと1881年に約束しました。"]),
  ],
});
const read = [{ noteId: "a", startLine: 1, endLine: 5 }];

describe("checking an answer's citations", () => {
  it("finds each cited sentence, with the mark before or after the full stop", () => {
    const text =
      "まとめです。\n- 呼吸はATPを作る [S1 L1]。\n- 水ができる。[S1 L3] 以上です。";
    expect(claims(text).map((c) => [c.body, c.marks])).toEqual([
      ["- 呼吸はATPを作る", "[S1 L1]。"],
      ["- 水ができる。", "[S1 L3]"],
    ]);
  });
  it("moves a citation to the read lines that say the sentence", () => {
    expect(
      realign(
        "電子伝達系では酸素が使われて水ができます [S1 L5]。次です。",
        materials,
        read,
      ),
    ).toBe("電子伝達系では酸素が使われて水ができます [S1 L3]。次です。");
  });
  it("leaves supported, unmatched and unread citations alone", () => {
    for (const text of [
      "光合成と呼吸は使う酵素も場所も違います [S1 L5]。",
      "細胞は不思議な存在です [S1 L1]。",
      "国会を1890年に開くと約束しました [S1 L1]。",
      "Respiration releases energy [S1 L1].",
    ])
      expect(realign(text, materials, read)).toBe(text);
  });
  it("counts numbers that the lines do not contain against a sentence", () => {
    const line = "国会を1890年に開くと1881年に約束しました。";
    expect(support("1881年に国会を約束", line)).toBeGreaterThan(
      support("1885年に国会を約束", line),
    );
  });
  it("adds lines around a citation that says only part of the sentence", () => {
    const { materials } = new StudyTools({
      notes: [
        page("c", "学習", [
          "強化は行動を増やし、罰は行動を減らします。",
          "",
          "負の強化は嫌なものを取り除くことです。",
        ]),
      ],
    });
    expect(
      realign(
        "負の強化は嫌なものを取り除くことで行動を増やし、罰は行動を減らします [S1 L3]。",
        materials,
        [{ noteId: "c", startLine: 1, endLine: 3 }],
      ),
    ).toContain("[S1 L1-L3]。");
  });
  it("does not replace a citation that partly fits", () => {
    const { materials } = new StudyTools({
      notes: [
        page("d", "民法", [
          "民法入門の第3回、契約の取消しについて話します。",
          "",
          "取り消すと初めにさかのぼって無効になります。",
        ]),
      ],
    });
    const text =
      "民法入門の第3回では、契約の取消しはさかのぼって無効になると話しています [S1 L3]。";
    const moved = realign(text, materials, [
      { noteId: "d", startLine: 1, endLine: 3 },
    ]);
    expect(moved).toMatch(/L3\]。$/);
  });
});
