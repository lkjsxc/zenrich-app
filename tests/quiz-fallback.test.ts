import { describe, expect, it } from "vitest";
import {
  answerSchema,
  choiceLabel,
  fallbackSolution,
  guessChoice,
  nextSolution,
  parseReply,
  QuizAnswerError,
  readSolution,
  validateSolution,
  type Quiz,
} from "../src/ai/study";
import { fitQuizNotes } from "../src/study/excerpts";
import { solveWithPool } from "../src/study/pool";
import { newRun } from "../src/study/model";

// The shape Study uses for 確認テスト: the question in the statement, the
// question text only labelling circled-number choices (synthetic content).
const quiz: Quiz = {
  title: "確認テスト",
  statement: "研究が一区切りつくのは次のどれか",
  questions: [
    {
      id: "q1",
      text: "【選択肢】",
      kind: "single",
      options: [
        "① 論文を発表したとき",
        "② 学会で話したとき",
        "③ 計算が終わったとき",
        "④ 実験が終わったとき",
      ],
    },
  ],
};
const two: Quiz = {
  ...quiz,
  questions: [
    quiz.questions[0],
    {
      id: "q2",
      text: "単位",
      kind: "single",
      options: ["メートル", "キログラム"],
    },
  ],
};
const word: Quiz = {
  ...quiz,
  questions: [{ id: "q1", text: "Write", kind: "word", options: [] }],
};
const boxes: Quiz = {
  ...quiz,
  questions: [{ ...quiz.questions[0], kind: "multiple" }],
};

describe("the next answer after a wrong one", () => {
  it("changes one question at a time and never repeats an answer", () => {
    const [a, b, c, d] = two.questions[0].options;
    const wrong = [[b, "メートル"]];
    const tried = () => {
      const next = nextSolution(two, wrong)!;
      const labels = next.answers.map(
        (x, i) => two.questions[i].options[x.choices[0] - 1],
      );
      wrong.push(labels);
      return labels;
    };
    expect([tried(), tried(), tried(), tried()]).toEqual([
      [a, "メートル"],
      [c, "メートル"],
      [d, "メートル"],
      [b, "キログラム"],
    ]);
    expect(nextSolution(two, wrong)).toBeUndefined();
  });
  it("recognizes a wrong option whose number changed, but not 2.5 as one", () => {
    const ask = (options: string[], wrong: string) => {
      const q = { ...quiz, questions: [{ ...quiz.questions[0], options }] };
      const next = nextSolution(q, [[wrong]])!;
      return options[next.answers[0].choices[0] - 1];
    };
    expect(ask(["① b", "② a"], "② b")).toBe("② a");
    expect(ask(["1. b", "2. a"], "2. b")).toBe("2. a");
    expect(ask(["1.5", "2.5"], "1.5")).toBe("2.5");
  });
  it("has nothing to offer for a written or a different quiz", () => {
    expect(nextSolution(word, [["x"]])).toBeUndefined();
    expect(nextSolution(quiz, [["another quiz's option"]])).toBeUndefined();
    expect(nextSolution(quiz, [])).toBeUndefined();
  });
});
describe("reading model replies", () => {
  it("repairs option text in `text`, numeric strings, circled marks and zero-based numbers", () => {
    const ok = { id: "q1", choices: [1], text: "" };
    for (const answer of [
      { id: "q1", choices: [1], text: "論文を発表したとき" },
      { id: "q1", choices: ["1"], text: "" },
      { id: "q1", choices: ["①"], text: "" },
      { id: "q1", choices: [0], text: "" },
      { id: "q1", choices: [], text: "① 論文を発表したとき" },
      { id: "q1", choice: 1 },
    ])
      expect(
        readSolution(
          { certain: true, explanation: "x", answers: [answer] },
          quiz,
        ).answers,
      ).toEqual([ok]);
  });
  it.each([
    [["1.5", "2.5", "3.5"], "2.5", 2],
    [["① 東京", "② 大阪"], "大阪", 2],
  ])("matches a label copied into `text`: %j, %s", (options, text, n) => {
    const q: Quiz = {
      ...quiz,
      questions: [{ ...quiz.questions[0], options }],
    };
    const reply = JSON.stringify({
      certain: true,
      explanation: "x",
      answers: [{ id: "q1", choices: [], text }],
    });
    expect(readSolution(parseReply(reply), q).answers[0].choices).toEqual([n]);
  });
  it("parses JSON inside Markdown fences or prose", () => {
    const body =
      '{"certain":true,"explanation":"x","answers":[{"id":"q1","choices":[2],"text":""}]}';
    for (const reply of [
      body,
      "```json\n" + body + "\n```",
      "Answer: " + body + " Done.",
    ])
      expect(readSolution(parseReply(reply), quiz).answers[0].choices).toEqual([
        2,
      ]);
    expect(() => parseReply("no json here")).toThrow(QuizAnswerError);
  });
  it("reads formulas the model did not escape", () => {
    // The first one is the bundled model's own reply on a Mac.
    const said = (explanation: string, text: string) =>
      `{"certain":true,"explanation":"${explanation}","answers":[{"id":"q1","choices":[],"text":"${text}"}]}`;
    const read = (reply: string) => readSolution(parseReply(reply), word);
    expect(
      read(said(String.raw`図には \(x = 47\) と明記`, "47")),
    ).toMatchObject({
      explanation: String.raw`図には \(x = 47\) と明記`,
      answers: [{ text: "47" }],
    });
    expect(
      read(said(String.raw`a\n次 \"c\"`, String.raw`\(\frac{1}{2}\)`)),
    ).toMatchObject({
      explanation: 'a\n次 "c"',
      answers: [{ text: String.raw`\(\frac{1}{2}\)` }],
    });
    // Valid JSON as it stands, but its \f and \t begin TeX commands.
    for (const tex of [String.raw`\frac{1}{2}`, String.raw`3\times 4`])
      expect(read(said(String.raw`First\nNext`, tex))).toMatchObject({
        explanation: "First\nNext",
        answers: [{ text: tex }],
      });
    // Escaped as it should be, nothing changes.
    expect(read(said(String.raw`\\(\\frac{1}{2}\\)\n次`, "1/2"))).toMatchObject(
      {
        explanation: String.raw`\(\frac{1}{2}\)` + "\n次",
      },
    );
  });
  it("keeps the usable answers when one cannot be used", () => {
    try {
      readSolution(
        {
          certain: true,
          explanation: "x",
          answers: [
            { id: "q1", choices: [9], text: "" },
            { id: "q2", choices: [2], text: "" },
          ],
        },
        two,
      );
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(QuizAnswerError);
      expect((e as QuizAnswerError).partial).toEqual([
        null,
        { id: "q2", choices: [2], text: "" },
      ]);
    }
  });
  it("submits the AI's own best answer when it is unsure, whatever the question", () => {
    const unsure = {
      certain: false,
      explanation: "thin evidence",
      answers: [{ id: "q1", choices: [3], text: "" }],
    };
    expect(readSolution(unsure, quiz)).toMatchObject({
      basis: "unsure",
      answers: [{ choices: [3] }],
    });
    const written = [{ id: "q1", choices: [], text: "論文" }];
    expect(readSolution({ ...unsure, answers: written }, word)).toMatchObject({
      certain: false,
      basis: "unsure",
      answers: written,
    });
    const several = [{ id: "q1", choices: [1, 3], text: "" }];
    expect(readSolution({ ...unsure, answers: several }, boxes)).toMatchObject({
      basis: "unsure",
      answers: several,
    });
    // An empty text is no answer: there is nothing to submit.
    expect(() =>
      readSolution(
        { ...unsure, answers: [{ id: "q1", choices: [], text: "" }] },
        word,
      ),
    ).toThrow(QuizAnswerError);
    // A page runner still refuses an unmarked uncertain answer.
    expect(() => validateSolution({ ...unsure }, quiz)).toThrow("AI stopped");
  });
});

describe("fallback picks keep a 4-choice run moving", () => {
  it("matches number choices to the lecture's words, not to source labels, links or time marks", () => {
    const sum: Quiz = {
      title: "Quiz",
      statement: "What is 2 + 2?",
      questions: [
        { id: "q1", text: "", kind: "single", options: ["3", "4", "5", "6"] },
      ],
    };
    const notes =
      "[S1] Short video\nSource: https://example.invalid/3\n\n[00:03–00:35] In this lecture, two plus two is 4.\n\n---\n\n[S3] Handout\nSource: https://example.invalid/5\n\nNo numbers here.";
    expect(guessChoice(sum, sum.questions[0], notes)).toBe(2);
  });
  it("picks the choice whose wording appears in the lecture", () => {
    const notes = "研究の最後に最も大事なのは論文を発表することです。";
    expect(guessChoice(quiz, quiz.questions[0], notes)).toBe(1);
    const pick = fallbackSolution(quiz, "AI returned nothing", notes)!;
    expect(pick).toMatchObject({
      basis: "guess",
      certain: false,
      answers: [{ id: "q1", choices: [1], text: "" }],
    });
    expect(pick.explanation).toMatch(
      /^Fallback pick — AI could not answer \(AI returned nothing\)/,
    );
    expect(validateSolution(pick, quiz)).toEqual(pick);
  });
  it("gives a stable valid pick without lecture text", () => {
    const a = fallbackSolution(quiz, "offline")!,
      b = fallbackSolution(quiz, "offline")!;
    expect(a.answers).toEqual(b.answers);
    expect(a.answers[0].choices[0]).toBeGreaterThanOrEqual(1);
    expect(a.answers[0].choices[0]).toBeLessThanOrEqual(4);
  });
  it("keeps usable AI answers, picks for a checkbox question and never makes up a written answer", () => {
    const kept = { id: "q2", choices: [2], text: "" };
    expect(fallbackSolution(two, "x", "", [null, kept])!.answers[1]).toEqual(
      kept,
    );
    expect(fallbackSolution(word, "x")).toBeUndefined();
    expect(
      fallbackSolution(boxes, "x", "最後に論文を発表します。")!.answers,
    ).toEqual([{ id: "q1", choices: [1], text: "" }]);
  });
  it("strips choice marks for labels", () => {
    expect(choiceLabel("① 論文")).toBe("論文");
    expect(choiceLabel("2. Mass")).toBe("Mass");
    expect(choiceLabel("(a) Mass")).toBe("Mass");
  });
});

describe("constrained answer schema", () => {
  it("allows only valid one-based choices and an empty text for choice questions", () => {
    const schema = answerSchema(two) as any;
    const [q1, q2] = schema.properties.answers.prefixItems;
    expect(q1.properties.choices).toMatchObject({
      minItems: 1,
      maxItems: 1,
      items: { enum: [1, 2, 3, 4] },
    });
    expect(q1.properties.text).toEqual({ const: "" });
    expect(q2.properties.id).toEqual({ const: "q2" });
    expect(schema.properties.answers).toMatchObject({
      minItems: 2,
      maxItems: 2,
    });
    // llama.cpp rejects `items: false` (measured), so it is not used.
    expect(schema.properties.answers.items).toBeUndefined();
  });
});

describe("lecture text over the budget", () => {
  it("sends the complete text when it fits", () => {
    expect(fitQuizNotes(quiz, "short", [12000])).toEqual({
      notes: "short",
      excerpted: false,
    });
  });
  it.each([quiz, boxes, word])(
    "sends the most related passages, within budget (%#)",
    (quiz) => {
      const filler = "関係のない雑談です。\n".repeat(3000);
      const notes = `[S1] 講義\nSource: x\n\n${filler}研究が一区切りつくのは論文を発表したときです。\n${filler}`;
      const fitted = fitQuizNotes(quiz, notes, [12000]);
      expect(fitted.excerpted).toBe(true);
      expect(
        JSON.stringify({ quiz, notes: fitted.notes }).length,
      ).toBeLessThanOrEqual(12000);
      expect(fitted.notes).toContain("論文を発表したとき");
      expect(fitted.notes).toContain("[S1] 講義");
    },
  );
});

describe("cooling-down connections", () => {
  it("fails instead of waiting when asked not to wait", async () => {
    const profile = {
      id: "free",
      label: "Free",
      provider: {
        protocol: "openai" as const,
        baseUrl: "https://openrouter.ai/api/v1",
        model: "x:free",
        freeOnly: true,
        maxTokens: 100,
        contextChars: 12000,
        instruction: "",
      },
    };
    const record = newRun({
      course: "/courses/1",
      chapters: [],
      originChapter: "/courses/1/chapters/1",
      start: 0,
      scope: "chapter",
      quizzes: true,
    });
    record.checkpoint.retries = {
      free: { failures: 1, until: Date.now() + 3600000, exhausted: false },
    };
    let waited = false;
    await expect(
      solveWithPool(
        [profile],
        quiz,
        record,
        "",
        new AbortController().signal,
        async () => {},
        {
          noWait: true,
          wait: async () => {
            waited = true;
          },
        },
      ),
    ).rejects.toThrow("cooling down");
    expect(waited).toBe(false);
  });
});
