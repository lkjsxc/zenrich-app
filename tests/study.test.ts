import { describe, it, expect, vi, afterEach } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import {
  chosenOptions,
  fallbackSolution,
  nextSolution,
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
      text: "【選択肢】",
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
      '<div role="dialog" aria-label="教材モーダル"><h3>Practice</h3><section class="exercise"><div class="statement">Listen.</div><ul><li class="exercise-item"><div class="question">【選択肢】</div><div class="choice-options choice-options--audio" role="radiogroup"><div role="radio" aria-checked="false">音声1</div></div></li></ul></section><button disabled>答え合わせ</button></div>',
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
        `<div role="dialog" aria-label="教材モーダル"><h3>Practice</h3><section class="exercise"><div class="statement">${statement}</div><ul><li class="exercise-item"><div class="question">【選択肢】</div>${choices}</li></ul></section><button${enabled ? "" : " disabled"}>答え合わせ</button></div>`,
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
      `<div role="dialog" aria-label="教材モーダル"><h3>Practice</h3><section class="exercise"><div class="statement">2 + 2?</div><ul><li class="exercise-item"><div class="question">【選択肢】</div><input type="radio" name="q" aria-labelledby="a"/><label id="a" aria-hidden="true">3</label><input type="radio" name="q" aria-labelledby="b"/><label id="b" aria-hidden="true">4</label></li></ul><script type="application/json">{"correct":"NEVER READ THIS"}</script></section><button disabled>答え合わせ</button></div>`,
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
      .insertAdjacentHTML("beforeend", "<audio src='question.mp3'></audio>");
    expect(adapter.observe(plan)).toMatchObject({ kind: "blocked" });
    d.window.close();
  });
  const exercise = (section: string) => {
    const d = page(),
      doc = d.window.document;
    doc.body.insertAdjacentHTML(
      "beforeend",
      `<div role="dialog" aria-label="教材モーダル"><h3>確認</h3>${section}<button>答え合わせ</button></div>`,
    );
    return { d, doc, adapter: new StudyDOM(doc), plan: createPlan(doc, 0) };
  };
  it("reads formulas as their TeX, the same before and after a choice", () => {
    // Made-up question, drawn by Study's own exercise script and MathJax.
    const { d, doc, adapter, plan } = exercise(
      readFileSync("tests/fixtures/study-formula.html", "utf8"),
    );
    const o = adapter.observe(plan);
    if (o.kind !== "quiz") throw new Error(`Expected quiz: ${o.kind}`);
    expect(o.quiz.statement).toBe(
      "２進数 \\(01010011_{(2)}\\) を10進数にしたものはどれか。ただし \\(0 < x\\) とする。 \\[ \\sum_{i=1}^{n} i \\]",
    );
    expect(o.quiz.questions[0]).toMatchObject({
      text: "【選択肢】",
      options: ["\\(2^{8}\\)通り", "\\(\\frac{1}{2}\\)", "28", "83"],
    });
    const chosen = (n: number) => ({
      ...solution,
      answers: [{ id: "q1", choices: [n], text: "" }],
    });
    adapter.apply(o, chosen(2));
    const after = adapter.observe(plan);
    expect(after.kind === "quiz" && after.quiz).toEqual(o.quiz);
    // Study folds the other choices away.
    doc
      .querySelectorAll<HTMLElement>(".choice-options__option")
      .forEach((el, i) => i !== 1 && (el.style.display = "none"));
    expect(adapter.answered(o.quiz, chosen(2))).not.toBeNull();
    expect(adapter.answered(o.quiz, chosen(1))).toBeNull();
    // Without its TeX a drawn formula is only shapes.
    doc.querySelector('script[type^="math/tex"]')!.remove();
    expect(adapter.observe(plan)).toMatchObject({
      kind: "blocked",
      reason: expect.stringContaining("数式を文字として読み取れない"),
    });
    d.window.close();
  });
  it("keeps powers and indices of HTML choices apart from plain numbers", () => {
    const labels = ["2<sup>5</sup>", "25", "a<sub>1</sub>", "10"];
    const { d, doc, adapter, plan } = exercise(
      `<section class="exercise"><div class="statement">2<sup>3</sup> × 2<sup>2</sup> はどれか。</div><ul><li class="exercise-item"><div class="question">【選択肢】</div>${labels.map((l) => `<label>${l}</label>`).join("")}</li></ul></section>`,
    );
    for (const label of doc.querySelectorAll("label")) {
      const radio = doc.createElement("input");
      radio.type = "radio";
      radio.name = "q";
      label.prepend(radio);
    }
    const o = adapter.observe(plan);
    if (o.kind !== "quiz") throw new Error(`Expected quiz: ${o.kind}`);
    expect(o.quiz.statement).toBe("2^{3} × 2^{2} はどれか。");
    expect(o.quiz.questions[0].options).toEqual(["2^{5}", "25", "a_{1}", "10"]);
    // 25 was wrong; 2^5 is still another answer to try.
    expect(nextSolution(o.quiz, [["25"]])?.answers[0].choices).toEqual([1]);
    // Study folds the other choices away.
    adapter.apply(o, {
      ...solution,
      answers: [{ id: "q1", choices: [1], text: "" }],
    });
    doc.querySelectorAll("label").forEach((el, i) => i && el.remove());
    expect(
      adapter.answered(o.quiz, {
        ...solution,
        answers: [{ id: "q1", choices: [1], text: "" }],
      }),
    ).not.toBeNull();
    d.window.close();
  });
  it("reads a question beside a figure unless its choices cannot be told apart", () => {
    const see = (statement: string, fields: string) => {
      const { d, doc, adapter, plan } = exercise(
        `<section class="exercise"><div class="statement">${statement}</div><ul><li class="exercise-item"><div class="question">【選択肢】</div>${fields}</li></ul></section>`,
      );
      return { d, doc, adapter, plan, seen: adapter.observe(plan) };
    };
    const radios = (...labels: string[]) =>
      labels
        .map((l) => `<label><input type="radio" name="q"/>${l}</label>`)
        .join("");
    const figure = '<img src="figure.png">';
    const { doc, adapter, plan, seen } = see(
      `図の値はどれか。${figure}`,
      radios("1", "2"),
    );
    if (seen.kind !== "quiz") throw new Error(`Expected quiz: ${seen.kind}`);
    expect(seen.quiz.statement).toBe("図の値はどれか。 [図]");
    // Folded after the pick: the run must not stop between pick and submit.
    adapter.apply(seen, solution);
    const other = doc.querySelector("label")!;
    other.querySelector("input")!.getClientRects = () =>
      [] as unknown as DOMRectList;
    other.style.display = "none";
    expect(adapter.observe(plan).kind).toBe("quiz");
    expect(adapter.answered(seen.quiz, solution)).not.toBeNull();
    expect(
      see('どれか。<img alt="回路図" src="a.png">', radios("1", "2")).seen,
    ).toMatchObject({ quiz: { statement: "どれか。 [図: 回路図]" } });
    // Pictures without a lasting address cannot be told apart.
    expect(
      see("どれか。", radios("<canvas></canvas>", '<img src="blob:x">')).seen,
    ).toMatchObject({
      kind: "blocked",
      reason: expect.stringContaining("図の中身を見ないと"),
    });
    // Whether these can be answered depends on the AI: solveQuiz decides.
    for (const fields of [
      '<input type="text"/>',
      '<label><input type="checkbox"/>1</label>',
    ])
      expect(
        see('<img src="https://cdn.example/a.png">', fields).seen,
      ).toMatchObject({
        kind: "quiz",
        quiz: { statement: "[図]" },
        pictures: [{ at: "statement", url: "https://cdn.example/a.png" }],
      });
  });
  it("tries choices that are only pictures one after another", () => {
    // Study's markup of 2026-12-27 with made-up pictures: no alt text, and an
    // address that is signed again on every visit.
    const files = ["a1/11.svg", "b2/22.svg", "c3/33.svg", "d4/44.svg"];
    const visit = (order: string[], signature: string) => {
      const img = (file: string) =>
        `<img src="https://cdn.example/${file}?Signature=${signature}" alt="">`;
      const page = exercise(
        `<section class="exercise"><div class="statement section-item">表示はどれか。<br>${img("e5/55.png")}</div><ul class="section-item question-list"><li class="exercise-item" data-type="normal"><div class="question">【選択肢】</div><div class="choice-options choice-options--html">${order.map((file, i) => `<div class="choice-options__option"><input type="radio" name="q" id="q-${i}" aria-labelledby="q-${i}-label"><label for="q-${i}" aria-hidden="true"><span class="choice-options__value" id="q-${i}-label">${img(file)}</span></label></div>`).join("")}</div></li></ul></section>`,
      );
      const seen = page.adapter.observe(page.plan);
      if (seen.kind !== "quiz")
        throw new Error(`Expected quiz: ${JSON.stringify(seen)}`);
      return { ...page, seen };
    };
    const wrong: string[][] = [];
    const sent: string[] = [];
    let order = files;
    for (let n = 0; n < files.length; n++) {
      const { d, doc, adapter, plan, seen } = visit(order, `s${n}`);
      expect(seen.quiz.statement).toBe("表示はどれか。 [図]");
      expect(new Set(seen.quiz.questions[0].options).size).toBe(4);
      // Whole addresses for reading them now, beside the quiz and not in it.
      expect(seen.pictures).toEqual([
        {
          at: "statement",
          url: `https://cdn.example/e5/55.png?Signature=s${n}`,
        },
        ...order.map((file, i) => ({
          at: `q1 choice ${i + 1}`,
          url: `https://cdn.example/${file}?Signature=s${n}`,
        })),
      ]);
      expect(JSON.stringify(seen.quiz)).not.toContain("Signature");
      const next = n
        ? nextSolution(seen.quiz, wrong)
        : fallbackSolution(seen.quiz, "no answer");
      if (!next) throw new Error(`Nothing left to try after ${n}`);
      expect(next.explanation).toMatch(/icked choice \d \(\[図\]\)/);
      const at = next.answers[0].choices[0] - 1;
      sent.push(order[at]);
      wrong.push(chosenOptions(seen.quiz, next));
      // Folded after the pick, as Study does before it is submitted.
      adapter.apply(seen, next);
      const after = adapter.observe(plan);
      expect(after.kind === "quiz" && after.quiz).toEqual(seen.quiz);
      doc
        .querySelectorAll<HTMLElement>(".choice-options__option")
        .forEach((el, i) => i !== at && (el.style.display = "none"));
      expect(adapter.answered(seen.quiz, next)).not.toBeNull();
      d.window.close();
      order = [...order.slice(1), order[0]];
    }
    expect([...sent].sort()).toEqual(files);
    expect(nextSolution(visit(order, "z").seen.quiz, wrong)).toBeUndefined();
  });
  it("tries picture choices that share one alt text one after another", () => {
    const { d, doc, adapter, plan } = exercise(
      `<section class="exercise"><div class="statement">円はどれか。</div><ul><li class="exercise-item"><div class="question">【選択肢】</div>${"<label></label>".repeat(4)}</li></ul></section>`,
    );
    doc.querySelectorAll("label").forEach((label, i) => {
      const radio = doc.createElement("input");
      radio.type = "radio";
      radio.name = "q";
      const picture = doc.createElement("img");
      picture.src = `https://cdn.example/${i}.png?Signature=s`;
      picture.alt = "選択肢の画像";
      label.append(radio, picture);
    });
    const seen = adapter.observe(plan);
    if (seen.kind !== "quiz") throw new Error(`Expected quiz: ${seen.kind}`);
    const wrong: string[][] = [];
    const sent: number[] = [];
    let next = fallbackSolution(seen.quiz, "no answer");
    while (next) {
      expect(next.explanation).toContain("([図: 選択肢の画像])");
      sent.push(next.answers[0].choices[0]);
      wrong.push(chosenOptions(seen.quiz, next));
      next = nextSolution(seen.quiz, wrong);
    }
    expect(sent.sort()).toEqual([1, 2, 3, 4]);
    d.window.close();
  });
});
