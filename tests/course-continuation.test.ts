import { JSDOM } from "jsdom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setTimeout as realDelay } from "node:timers/promises";
import { CourseRunner, questionHash } from "../companion/course-runner";
import { StudyDOM } from "../companion/study-dom";
import { newRun } from "../src/study/model";
import type { Quiz, Solution } from "../src/ai/study";

// Both tests drive the runner over made-up pages with the real StudyDOM.
const course = "/courses/1";
const chapter = (n: number) => `${course}/chapters/${n}`;
function site() {
  const d = new JSDOM("", {
    url: `https://www.nnn.ed.nico${chapter(1)}`,
    pretendToBeVisual: true,
  });
  Object.defineProperty(d.window.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
  });
  d.window.Element.prototype.getClientRects = () =>
    [{ width: 20, height: 20 }] as unknown as DOMRectList;
  const doc = d.window.document;
  const go = (path: string) =>
    d.reconfigure({ url: `https://www.nnn.ed.nico${path}` });
  /** Draw a chapter's list. A material opens the given exercise. */
  const list = (n: number, items: [string, string][], exercise = "") => {
    doc.body.innerHTML = `<ul aria-label="必修教材リスト">${items
      .map(([label, status]) => `<li><button>${label}</button>${status}</li>`)
      .join(
        "",
      )}</ul><nav aria-label="ページネーション"><button${n === 3 ? " disabled" : ""}>次へ</button></nav>`;
    doc
      .querySelectorAll<HTMLElement>('[aria-label="必修教材リスト"] button')
      .forEach((b, i) => {
        b.onclick = () => {
          opened.push(b.textContent!);
          go(`${chapter(n)}/exercise/${i + 1}`);
          doc.body.insertAdjacentHTML(
            "beforeend",
            `<div role="dialog" aria-label="教材モーダル"><h3>確認テスト</h3>${exercise}<button id="check">答え合わせ</button></div>`,
          );
          doc.querySelector<HTMLElement>("#check")!.onclick = () => {
            submitted.push(b.textContent!);
          };
        };
      });
  };
  const opened: string[] = [],
    submitted: string[] = [];
  return { d, doc, go, list, opened, submitted };
}
const record = () => {
  const r = newRun({
    course,
    chapters: [1, 2, 3].map((n) => ({ path: chapter(n), title: `第${n}回` })),
    originChapter: chapter(1),
    start: 0,
    scope: "course",
    quizzes: false,
  });
  r.checkpoint.phase = "ready";
  return r;
};
async function run(doc: Document, r = record(), reconcile = false) {
  const runner = new CourseRunner(
    new StudyDOM(doc),
    async () => Promise.reject(new Error("No AI in this test.")),
    async (saved) => saved,
    () => {},
  );
  const done = runner.run(r, reconcile);
  for (let i = 0; i < 1000 && runner.running; i++) {
    await realDelay(1);
    await vi.advanceTimersByTimeAsync(500);
  }
  if (runner.running) runner.pause("The test ran out of time.");
  await done;
  return runner.record!;
}
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("does not skip a chapter whose list appears after its address", async () => {
  const s = site();
  const show = (n: number) => {
    s.list(n, [[`講義${n}`, n === 2 ? "" : "視聴済み"]]);
    s.doc.querySelector<HTMLElement>("nav button")!.onclick = () => {
      // The address changes at once; the finished chapter's list stays on
      // screen until the next one has loaded.
      s.go(chapter(n + 1));
      setTimeout(() => show(n + 1), 2000);
    };
  };
  show(1);
  const r = await run(s.doc);
  expect(s.opened).toEqual(["講義2"]);
  expect(r.checkpoint.chapter).toBe(chapter(2));
  expect(r.status).not.toBe("done");
  s.d.window.close();
});

it.each([
  ["増加する", 1],
  ["増加するとは限らない", 0],
])(
  "submits only this run's own saved choice (%s shown)",
  async (shown, submissions) => {
    const quiz: Quiz = {
      title: "確認テスト",
      statement: "需要はどうなるか。",
      questions: [
        {
          id: "q1",
          text: "一つ選びなさい",
          kind: "single",
          options: ["増加する", "増加するとは限らない"],
        },
      ],
    };
    const answer: Solution = {
      certain: true,
      explanation: "講義の説明による。",
      answers: [{ id: "q1", choices: [1], text: "" }],
    };
    const s = site();
    s.list(
      1,
      [["確認テスト", ""]],
      `<section class="exercise"><div class="statement">${quiz.statement}</div><ul><li class="exercise-item"><div class="question">${quiz.questions[0].text}</div><div>${shown}</div></li></ul></section>`,
    );
    const r = record();
    r.plan.quizzes = true;
    Object.assign(r.checkpoint, {
      labels: ["確認テスト"],
      phase: "prepared",
      materialUrl: `${chapter(1)}/exercise/1`,
      question: await questionHash(quiz),
      answer,
      quiz,
    });
    await run(s.doc, r, true);
    expect(s.submitted).toHaveLength(submissions);
    s.d.window.close();
  },
);
