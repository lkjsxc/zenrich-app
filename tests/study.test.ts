import { describe, it, expect, vi, afterEach } from "vitest";
import { JSDOM } from "jsdom";
import {
  quizSchema,
  validateSolution,
  type Quiz,
  type Solution,
} from "../src/ai/study";
import { providerRequest } from "../src/ai/providers";
import { defaultSettings } from "../src/core/schema";
import {
  StudyDOM,
  createPlan,
  lessons,
  chapterPath,
  differentMaterial,
  type Observation,
} from "../companion/study-dom";

const quiz: Quiz = {
  title: "Practice",
  statement: "2 + 2?",
  questions: [
    {
      id: "q1",
      text: "Choose one",
      kind: "single",
      options: ["3", "4", "5", "6"],
    },
  ],
};
const solution: Solution = {
  certain: true,
  explanation: "Two plus two is four.",
  answers: [{ id: "q1", choices: [2], text: "" }],
};
afterEach(() => vi.useRealTimers());
describe("bounded quiz answers and provider costs", () => {
  it("rejects uncertainty, duplicate/out-of-range choices, extra actions, and mismatched questions", () => {
    expect(validateSolution(solution, quiz)).toEqual(solution);
    for (const invalid of [
      { ...solution, certain: false },
      { ...solution, command: "fetch('/submit')" },
      { ...solution, answers: [{ id: "q2", choices: [2], text: "" }] },
      { ...solution, answers: [{ id: "q1", choices: [5], text: "" }] },
      { ...solution, answers: [{ id: "q1", choices: [2, 2], text: "" }] },
      { ...solution, answers: [] },
    ])
      expect(() => validateSolution(invalid, quiz)).toThrow();
    expect(() => quizSchema.parse({ ...quiz, cookie: "secret" })).toThrow();
  });
  it("requires zero-price routing and refuses paid names or other endpoints when free-only is on", () => {
    const p = {
      ...defaultSettings.provider,
      baseUrl: "https://openrouter.ai/api/v1",
      model: "google/gemma-4-31b-it:free",
      freeOnly: true,
    };
    expect(providerRequest(p, "test", "").body).toMatchObject({
      provider: {
        max_price: { prompt: 0, completion: 0 },
        allow_fallbacks: false,
      },
    });
    expect(() =>
      providerRequest(
        { ...p, model: "deepseek/deepseek-v4-flash" },
        "test",
        "",
      ),
    ).toThrow("Free-only");
    expect(() =>
      providerRequest({ ...p, baseUrl: "https://other.example" }, "test", ""),
    ).toThrow("Free-only");
  });
});

function page() {
  const dom = new JSDOM(
    `<ul aria-label="必修教材リスト"><li><button>Practice</button></li><li><button disabled>Locked</button></li></ul>`,
    { url: "https://www.nnn.ed.nico/courses/1/chapters/2" },
  );
  Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
  });
  dom.window.Element.prototype.getClientRects = () =>
    [{ width: 20, height: 20 }] as unknown as DOMRectList;
  return dom;
}
describe("Study DOM boundary", () => {
  it("uses the visible side list without closing, but never clicks through overlays, inert regions, or locks", () => {
    const d = page(),
      doc = d.window.document,
      adapter = new StudyDOM(doc);
    const plan = createPlan(doc, 0);
    const list = doc.querySelector("ul")!;
    const next = list.querySelectorAll("button")[1];
    next.disabled = false;
    list.setAttribute("aria-hidden", "true");
    doc.body.insertAdjacentHTML(
      "beforeend",
      '<div role="dialog" aria-label="教材モーダル"></div>',
    );
    d.reconfigure({
      url: "https://www.nnn.ed.nico/courses/1/chapters/2/movie/3",
    });
    next.getBoundingClientRect = () =>
      ({ left: 10, top: 10, right: 110, bottom: 50 }) as DOMRect;
    let hit: Element | null = next;
    Object.defineProperty(doc, "elementFromPoint", { value: () => hit });
    const click = vi.spyOn(next, "click");
    expect(adapter.inlineNext(plan, 1)).toBe(next);
    adapter.openInline(plan, 1);
    expect(click).toHaveBeenCalledOnce();
    expect(list.getAttribute("aria-hidden")).toBe("true");
    hit = doc.querySelector('[role="dialog"]');
    expect(adapter.inlineNext(plan, 1)).toBeNull();
    expect(() => adapter.openInline(plan, 1)).toThrow(
      "次の教材を一覧から開けなかった",
    );
    hit = next;
    list.setAttribute("inert", "");
    expect(adapter.inlineNext(plan, 1)).toBeNull();
    list.removeAttribute("inert");
    next.disabled = true;
    expect(adapter.inlineNext(plan, 1)).toBeNull();
    next.disabled = false;
    list.setAttribute("hidden", "");
    expect(adapter.inlineNext(plan, 1)).toBeNull();
    list.removeAttribute("hidden");
    list.style.opacity = "0";
    expect(adapter.inlineNext(plan, 1)).toBeNull();
    list.style.opacity = "";
    next.textContent = "Changed";
    expect(() => adapter.inlineNext(plan, 1)).toThrow("教材の一覧が変わった");
    expect(click).toHaveBeenCalledOnce();
    d.window.close();
  });
  it.each([
    ["不合格", "合格", true],
    ["合格", "不合格", false],
    ["合格", "", true],
    ["不合格", "", false],
  ])(
    "uses the latest labeled result, not first-attempt history (%s → %s)",
    (first, latest, passed) => {
      const d = page(),
        result = page(),
        adapter = new StudyDOM(d.window.document);
      const plan = createPlan(d.window.document, 0);
      d.window.document.body.insertAdjacentHTML(
        "beforeend",
        '<div role="dialog" aria-label="教材モーダル"><h3>Practice</h3></div>',
      );
      result.reconfigure({
        url: "https://www.nnn.ed.nico/contents/courses/1/chapters/2/exercises/1/result",
      });
      result.window.document.body.innerHTML = `<ul><li>初回 ${first} (点数 ${first === "合格" ? 1 : 0}/1) 2026年10月6日(火)</li>${latest ? `<li>前回 ${latest} (点数 ${latest === "合格" ? 1 : 0}/1) 2026年10月6日(火)</li>` : ""}</ul><p>Explanation mentions 不正解 and 合格.</p>`;
      vi.spyOn(adapter, "documents").mockReturnValue([
        d.window.document,
        result.window.document,
      ]);
      expect(adapter.observe(plan)).toEqual({ kind: "result", passed });
      result.window.document.querySelector("ul")!.remove();
      expect(adapter.observe(plan)).toMatchObject({ kind: "blocked" });
      d.window.close();
      result.window.close();
    },
  );
  it("waits for the new result while the question still shows the old one", () => {
    const d = page(),
      frame = page(),
      adapter = new StudyDOM(d.window.document);
    const plan = createPlan(d.window.document, 0);
    d.window.document.body.insertAdjacentHTML(
      "beforeend",
      '<div role="dialog" aria-label="教材モーダル"><h3>Practice</h3></div>',
    );
    frame.reconfigure({
      url: "https://www.nnn.ed.nico/contents/courses/1/chapters/2/exercises/1/result",
    });
    vi.spyOn(adapter, "documents").mockReturnValue([
      d.window.document,
      frame.window.document,
    ]);
    const body = frame.window.document.body;
    const log = (name: string, result: string) =>
      `<li class="test-log"><p>${name} ${result} 2026年12月26日(土)</p></li>`;
    const old = log("初回", "不合格 (点数 0/1)");
    // The address is already the result's, the page still the question's.
    for (const button of [
      '<button disabled><span class="loading-dots"><span class="loading-dot"></span></span></button>',
      "<button>答え合わせ</button>",
    ]) {
      body.innerHTML = `<div class="test-logs"><ul>${old}</ul></div><section class="exercise">2 + 2?</section><footer class="footer"><div class="evaluate-button">${button}</div></footer>`;
      expect(adapter.observe(plan)).toEqual({ kind: "loading" });
    }
    body.innerHTML = `<div class="test-logs"><ul>${old}${log("前回", "合格 (点数 1/1)")}</ul></div><div class="answered"><section class="exercise">2 + 2?</section></div><footer class="footer"><div class="evaluate-button"><button>再受講する</button></div></footer>`;
    expect(adapter.observe(plan)).toEqual({ kind: "result", passed: true });
    d.window.close();
    frame.window.close();
  });
  it("stops with the reason at a question with audio choices", () => {
    const d = page(),
      adapter = new StudyDOM(d.window.document);
    const plan = createPlan(d.window.document, 0);
    d.window.document.body.insertAdjacentHTML(
      "beforeend",
      '<div role="dialog" aria-label="教材モーダル"><h3>Practice</h3><section class="exercise"><div class="statement">Listen.</div><ul><li class="exercise-item"><div class="question">Choose one</div><div class="choice-options choice-options--audio" role="radiogroup"><div role="radio" aria-checked="false">音声1</div></div></li></ul></section><button disabled>答え合わせ</button></div>',
    );
    expect(adapter.observe(plan)).toMatchObject({
      kind: "blocked",
      reason: expect.stringContaining("音声を聞いて選ぶ問題"),
    });
    d.window.close();
  });
  it("finds Study's one retry control, and explains when there is none", () => {
    const d = page(),
      result = page(),
      adapter = new StudyDOM(d.window.document);
    result.reconfigure({
      url: "https://www.nnn.ed.nico/contents/courses/1/chapters/2/exercises/1/result",
    });
    vi.spyOn(adapter, "documents").mockReturnValue([
      d.window.document,
      result.window.document,
    ]);
    const body = result.window.document.body;
    const found = (html: string) => {
      body.innerHTML = html;
      return adapter.retryButton()?.textContent ?? null;
    };
    for (const label of [
      "再受講する",
      "もう一度挑戦する",
      "再挑戦",
      "やり直す",
      "解きなおす",
    ])
      expect(found(`<a href="#">解説</a><button>${label}</button>`)).toBe(
        label,
      );
    expect(found("<button>もう一度動画を見る</button>")).toBeNull();
    expect(found("<button>解説をもう一度見る</button>")).toBeNull();
    expect(found("<button>もう一度学習する</button>")).toBeNull();
    expect(found("<button disabled>再挑戦</button>")).toBeNull();
    expect(
      found("<button>再挑戦</button><button>やり直す</button>"),
    ).toBeNull();
    // Known by its place in Study's result footer, whatever its wording.
    const footer = (label: string) =>
      `<footer class="footer"><div class="evaluate-button"><button class="u-button type-primary-light">${label}</button></div></footer>`;
    expect(found(footer("再受講する"))).toBe("再受講する");
    expect(found(footer("問題に戻る"))).toBe("問題に戻る");
    expect(found(footer("解説を見る"))).toBeNull();
    expect(found("<button>次へ</button>")).toBeNull();
    expect(adapter.resultControls().map((e) => e.textContent)).toEqual([
      "次へ",
    ]);
    d.window.close();
    result.window.close();
  });
  it("does not take a script's click for the student's", () => {
    const d = page(),
      adapter = new StudyDOM(d.window.document),
      act = vi.fn(),
      video = d.window.document.createElement("video");
    const stop = adapter.onStudentInput(video, act);
    d.window.document.body.click();
    expect(act).not.toHaveBeenCalled();
    stop();
    d.window.close();
  });
  it("refuses changed lists, locked controls, and another chapter", () => {
    const d = page(),
      doc = d.window.document,
      adapter = new StudyDOM(doc),
      plan = createPlan(doc, 0);
    expect(() => adapter.open(plan, 1)).toThrow("次の教材がまだ開けない");
    doc.querySelector("button")!.textContent = "Changed";
    expect(() => adapter.open(plan, 0)).toThrow("教材の一覧が変わった");
    expect(chapterPath("/courses/1/chapters/22")).not.toBe(plan.chapter);
    d.window.close();
  });
  it("reads visible completion beside an accessibility-hidden modal without reading CSS-hidden content or title words", () => {
    const d = page(),
      doc = d.window.document,
      list = doc.querySelector("ul")!;
    doc.querySelector("button")!.textContent = "正解の考え方";
    expect(lessons(doc)[0].complete).toBe(false);
    list.setAttribute("aria-hidden", "true");
    doc.querySelector("li")!.append("視聴済み");
    expect(lessons(doc)[0].complete).toBe(true);
    list.style.display = "none";
    expect(lessons(doc)[0].complete).toBe(false);
    d.window.close();
  });
  it("confirms Study's saved, collapsed choice and nothing else", () => {
    const d = page(),
      doc = d.window.document,
      adapter = new StudyDOM(doc);
    const view = (choices: string, statement = "2 + 2?", enabled = true) => {
      doc.querySelector('[role="dialog"]')?.remove();
      doc.body.insertAdjacentHTML(
        "beforeend",
        `<div role="dialog" aria-label="教材モーダル"><h3>Practice</h3><section class="exercise"><div class="statement">${statement}</div><ul><li class="exercise-item"><div class="question">Choose one</div><p>【選択肢】</p>${choices}</li></ul></section><button${enabled ? "" : " disabled"}>答え合わせ</button></div>`,
      );
    };
    const selected = (label: string) =>
      `<div class="choice-selected"><span><input type="radio" checked/></span><span aria-hidden="true">${label}</span></div>`;
    view(selected("4"));
    expect(adapter.answered(quiz, solution)?.textContent).toBe("答え合わせ");
    view(selected("4"), "2 + 2?", false);
    expect(adapter.answered(quiz, solution)).toBeNull();
    view(selected("4"), "");
    expect(adapter.answered(quiz, solution)).toBeNull();
    view(selected("3"));
    expect(adapter.answered(quiz, solution)).toBeNull();
    view(selected("4") + "<label><input type='radio'/>5</label>");
    expect(adapter.answered(quiz, solution)).toBeNull();
    // An option quoted in the statement is not an option still on display.
    const quoted = { ...quiz, statement: "Is 3 or 4 equal to 2 + 2?" };
    view(selected("4"), quoted.statement);
    expect(adapter.answered(quoted, solution)).not.toBeNull();
    // The inputs that were filled in still prove the answer while displayed.
    view(
      ["3", "4", "5", "6"]
        .map((o) => `<label><input type="radio" name="q"/>${o}</label>`)
        .join(""),
    );
    const inputs = [[...doc.querySelectorAll("input")]];
    expect(adapter.answered(quiz, solution, inputs)).toBeNull();
    inputs[0][1].checked = true;
    expect(adapter.answered(quiz, solution, inputs)).not.toBeNull();
    // A word answer is confirmed only from its own field.
    const word: Quiz = {
      ...quiz,
      questions: [{ ...quiz.questions[0], kind: "word", options: [] }],
    };
    const typed: Solution = {
      ...solution,
      answers: [{ id: "q1", choices: [], text: "four" }],
    };
    view(`<span>four</span>`);
    expect(adapter.answered(word, typed)).toBeNull();
    view(`<input type="text" value="four"/>`);
    expect(
      adapter.answered(word, typed, [[doc.querySelector("input")!]]),
    ).not.toBeNull();
    d.window.close();
  });
  it("tells a newly opened material from the last one in the same modal", () => {
    const video = (src: string) =>
      ({ currentSrc: src }) as unknown as HTMLVideoElement;
    const first = video("blob:1");
    const read = (o: Partial<Observation> & { kind: Observation["kind"] }) =>
      o as Observation;
    expect(
      differentMaterial(
        read({ kind: "result", passed: true }),
        read({ kind: "video", video: first }),
      ),
    ).toBe(true);
    expect(
      differentMaterial(
        read({ kind: "result", passed: true }),
        read({ kind: "result", passed: true }),
      ),
    ).toBe(false);
    expect(
      differentMaterial(
        read({ kind: "video", video: first }),
        read({ kind: "video", video: first }),
      ),
    ).toBe(false);
    expect(
      differentMaterial(
        read({ kind: "video", video: first }),
        read({ kind: "video", video: video("blob:2") }),
      ),
    ).toBe(true);
    expect(
      differentMaterial(
        read({ kind: "loading" }),
        read({ kind: "result", passed: true }),
      ),
    ).toBe(false);
    expect(
      differentMaterial(
        read({ kind: "quiz", quiz }),
        read({ kind: "quiz", quiz: { ...quiz, title: "Next" } }),
      ),
    ).toBe(true);
  });
  it("reads rendered questions and choices without reading embedded answer keys", () => {
    const d = page(),
      doc = d.window.document,
      adapter = new StudyDOM(doc),
      plan = createPlan(doc, 0);
    doc.body.insertAdjacentHTML(
      "beforeend",
      `<div role="dialog" aria-label="教材モーダル"><h3>Practice</h3><section class="exercise"><div class="statement">2 + 2?</div><ul><li class="exercise-item"><div class="question">Choose one</div><input type="radio" name="q" aria-labelledby="a"/><label id="a" aria-hidden="true">3</label><input type="radio" name="q" aria-labelledby="b"/><label id="b" aria-hidden="true">4</label></li></ul><script type="application/json">{"correct":"NEVER READ THIS"}</script></section><button disabled>答え合わせ</button></div>`,
    );
    const o = adapter.observe(plan);
    expect(o.kind).toBe("quiz");
    if (o.kind !== "quiz") throw new Error("Expected quiz");
    expect(o.quiz.questions[0].options).toEqual(["3", "4"]);
    expect(JSON.stringify(o.quiz)).not.toContain("NEVER READ");
    o.inputs[0][1].addEventListener("click", (event) => {
      if (event.detail !== 1 || event.view !== doc.defaultView)
        event.preventDefault();
    });
    o.inputs[0][1].click();
    expect(o.inputs[0][1].checked).toBe(false);
    adapter.apply(o, solution);
    expect(adapter.matches(o, solution)).toBe(true);
    doc
      .querySelector(".exercise-item")!
      .insertAdjacentHTML(
        "afterbegin",
        '<div class="shoumon-badge" data-testid="shoumon-badge-solved"><img class="shoumon-badge__img" alt="" src="check.png"></div>',
      );
    expect(adapter.observe(plan).kind).toBe("quiz");
    // Saving the choice re-renders the exercise; missing text is not final.
    const statement = doc.querySelector(".statement")!;
    statement.textContent = "";
    expect(adapter.observe(plan)).toEqual({
      kind: "loading",
      reason: expect.stringContaining("問題文を最後まで読み取れない"),
    });
    statement.textContent = "2 + 2?";
    expect(adapter.observe(plan).kind).toBe("quiz");
    expect(() => adapter.submit(o.submit)).toThrow(
      "ボタンが押せる状態にならない",
    );
    o.inputs[0][1].checked = false;
    expect(adapter.matches(o, solution)).toBe(false);
    doc
      .querySelector(".statement")!
      .insertAdjacentHTML("beforeend", "<img src='diagram.png'/>");
    expect(adapter.observe(plan)).toMatchObject({ kind: "blocked" });
    d.window.close();
  });
});
