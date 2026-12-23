import { describe, expect, it } from "vitest";
import { asksOneQuestion, StudyTools } from "../src/ai/agent";
import { bracketed, namesRef, withoutRefs } from "../src/ai/agent/review";

const { materials } = new StudyTools({
  notes: [
    {
      id: "a",
      title: "光合成",
      course: "生物学入門",
      sourceUrl: "",
      updatedAt: 1,
      body: "光合成の話です。\nルビスコは遅い酵素です。\nルビスコは光呼吸も起こします。\nカフェで話した例です。",
    },
  ],
});
const asks = (message: string, notes = materials.map((m) => m.note)) =>
  new StudyTools({ notes }).asksAbout(message);

describe("telling a course question from ordinary talk", () => {
  it("finds questions about a lecture, a course or a topic it teaches", () => {
    for (const q of [
      "ルビスコは何をする酵素？",
      "さっきの講義で何て言ってた？",
      "講義に出てきた酵素って何だっけ",
      "ルビスコって何だっけ",
      "第3回を要約して",
      "生物学のテストの範囲は？",
      "What did the lecturer warn about?",
    ])
      expect(asks(q), q).toBe(true);
  });
  it("leaves everyday talk alone, even when a word appears in a lecture", () => {
    for (const q of [
      "こんばんは！",
      "カフェのバイトって大変？",
      "講義に遅刻しそう",
      "カフェの店長の名前、何だっけ",
      "ルビスコって名前の猫を飼ってる",
      "ブラックホールはどうやってできるの？",
      "生物学入門の授業を休むんだ",
      "What should I cook tonight?",
    ])
      expect(asks(q), q).toBe(false);
    expect(asks("第3回を要約して", [])).toBe(false);
  });
  it("knows a quiz taken one question at a time", () => {
    for (const q of [
      "フランス革命の講義から、一問ずつクイズを出して",
      "クイズを1問出して",
      "Quiz me on this lecture, one question at a time",
    ])
      expect(asksOneQuestion(q), q).toBe(true);
    for (const q of [
      "クイズを10問出して",
      "クイズを11問出して",
      "1つ目の問題を解説して",
      "問題を一つずつ説明して",
      "この講義の問題点を一つ挙げて",
    ])
      expect(asksOneQuestion(q), q).toBe(false);
  });
  it("puts titles in place of short refs, but keeps citations", () => {
    expect(
      withoutRefs("S1の「光合成」（S1）はS1です [S1 L2]。", materials),
    ).toBe("「光合成」は「光合成」です [S1 L2]。");
    expect(withoutRefs("AWS S3とS2とS10", materials)).toBe("AWS S3とS2とS10");
    expect(bracketed("酵素です。S1 L2, S1 L3-L4 [S1 L1]")).toBe(
      "酵素です。[S1 L2], [S1 L3-L4] [S1 L1]",
    );
    expect(namesRef("[S1 L2] だけ", materials)).toBe(false);
    expect(namesRef("S1を読みます", materials)).toBe(true);
  });
});
