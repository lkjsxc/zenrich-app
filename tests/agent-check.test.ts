import { describe, expect, it } from "vitest";
import { StudyTools } from "../src/ai/agent";
import { check } from "../src/ai/agent/check";

const { materials } = new StudyTools({
  notes: [
    {
      id: "a",
      title: "条件づけ",
      course: "心理学",
      sourceUrl: "",
      updatedAt: 1,
      body: [
        "[00:00–00:05] えさという無条件刺激の直前にベルを鳴らします。",
        "",
        "[00:05–00:10] 寺内内閣は1918年に倒れました。",
        "",
        "[00:10–00:15] 罰は行動を減らします。",
      ].join("\n"),
    },
  ],
});
const read = [{ noteId: "a", startLine: 1, endLine: 5 }];

/** A model that calls the listed sentences wrong and answers with one correction. */
function model(wrong: string[], correction = "") {
  const asked: string[] = [];
  const ask = async (system: string, prompt: string, tokens: number) => {
    const sentence = prompt.split("entence:\n")[1];
    asked.push(`${tokens > 8 ? "correct" : "judge"} ${sentence}`);
    if (tokens > 8) return correction;
    return wrong.includes(sentence) ? "WRONG" : "OK";
  };
  const run = (text: string) => check(text, "違いは？", materials, read, ask);
  return { asked, run };
}
const bell = "ベルという無条件刺激を鳴らします";
const right = "えさという無条件刺激の前にベルを鳴らします";

describe("checking a finished answer against its cited lines", () => {
  it("corrects only the sentence that fails and keeps its citation", async () => {
    const { asked, run } = model([bell], right + "。");
    expect(
      await run(
        `まとめ：\n- ${bell} [S1 L1]。\n- 罰で行動は減ります [S1 L5]。`,
      ),
    ).toBe(`まとめ：\n- ${right} [S1 L1]。\n- 罰で行動は減ります [S1 L5]。`);
    expect(asked).toEqual([
      `judge ${bell}`,
      `judge ${bell}`,
      `correct ${bell}`,
      `judge ${right}。`,
      "judge 罰で行動は減ります",
    ]);
  });
  it("keeps the sentence when the correction fails, adds a number or is not one sentence", async () => {
    const text = `${bell} [S1 L1]。`;
    for (const [wrong, fix] of [
      [[bell, right], right],
      [[bell], "1950年にベルを鳴らしました"],
      [[bell], "一つ目\n二つ目"],
      [[bell], `${right} [S9 L9]`],
      [[bell], ""],
      [[bell], bell],
    ] as const)
      expect(await model([...wrong], fix).run(text)).toBe(text);
  });
  it("leaves out a correction that repeats what the answer already said", async () => {
    const said = "罰は行動を減らします [S1 L5]。";
    expect(
      await model(["罰はベルで決まります"], "罰は行動を減らします").run(
        `${said}罰はベルで決まります [S1 L5]。以上です。`,
      ),
    ).toBe(`${said}以上です。`);
  });
  it("asks nothing about copied, uncited or unread sentences", async () => {
    const { asked, run } = model([]);
    const text = `罰は行動を減らします [S1 L5]。一般論です。別の話です [S7 L2]。`;
    expect(await run(text)).toBe(text);
    expect(asked).toEqual([]);
  });
});
