import { JSDOM } from "jsdom";
import { describe, it, expect, vi, afterEach } from "vitest";
import { setTimeout as realDelay } from "node:timers/promises";
import { CourseRunner, questionHash } from "../companion/course-runner";
import { StudyDOM, type Observation } from "../companion/study-dom";
import { newRun, runRecordSchema, type RunRecord } from "../src/study/model";
import { claimCompanion } from "../companion/mount";
import type { Quiz, Solution } from "../src/ai/study";
import { logQuiz, type QuizLog } from "../src/study/quiz-log";
import { quizMarkdown } from "../src/core/course-export";
const quiz: Quiz = {
  title: "Practice",
  statement: "2 + 2?",
  questions: [
    { id: "q1", text: "【選択肢】", kind: "single", options: ["3", "4"] },
  ],
};
const answer: Solution = {
  certain: true,
  explanation: "2 + 2 = 4",
  answers: [{ id: "q1", choices: [2], text: "" }],
};
function fixture(
  count = 1,
  options: {
    completed?: boolean;
    locked?: boolean;
    failed?: boolean;
    delayed?: boolean;
    /** Real StudyDOM reads of a quiz page that re-renders while it saves a selection. */
    slowSave?: boolean;
    unreadable?: boolean;
    /** With slowSave: Study then shows only the chosen option, as it does
     * once it saves a choice. Its label sits outside the input's own box. */
    collapse?: boolean;
    /** With slowSave: the quiz opens already showing this saved choice. */
    savedChoice?: number;
  } = {},
) {
  const d = new JSDOM("", {
    url: "https://www.nnn.ed.nico/courses/1/chapters/1",
    pretendToBeVisual: true,
  });
  Object.defineProperty(d.window.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
  });
  d.window.Element.prototype.getClientRects = () =>
    [{ width: 20, height: 20 }] as unknown as DOMRectList;
  let chapter = 1,
    live = false,
    observation: Observation = { kind: "list" };
  const list = () => {
    d.window.document.body.innerHTML = `<ul aria-label="必修教材リスト"><li><button>Practice</button>${options.completed ? "合格" : ""}</li></ul><ul aria-label="レポートリスト"><li><button>Report ${chapter}</button></li></ul>`;
  };
  list();
  const inputs = [
    [
      { checked: false, value: "a" },
      { checked: false, value: "b" },
    ],
  ] as HTMLInputElement[][];
  const dom = new StudyDOM(d.window.document);
  vi.spyOn(dom, "nextChapterDisabled").mockImplementation(
    () => chapter === count,
  );
  const open = vi.spyOn(dom, "open").mockImplementation(() => {
    if (options.locked) throw new Error("Official material is locked.");
    d.reconfigure({
      url: `https://www.nnn.ed.nico/courses/1/chapters/${chapter}/exercise/1`,
    });
    const ready = () => {
      observation = {
        kind: "quiz",
        quiz,
        pictures: [],
        inputs,
        submit: {} as HTMLElement,
      };
    };
    if (options.slowSave) {
      live = true;
      observation = { kind: "loading" };
      const doc = d.window.document;
      const badge = `<div class="shoumon-badge" data-testid="shoumon-badge-solved"><img class="shoumon-badge__img" alt="" src="check.png"></div>`;
      const item = (checked: number) =>
        options.collapse && checked >= 0
          ? `${badge}<div class="question">${quiz.questions[0].text}</div><div class="choice-selected"><span><input type="radio" name="q" checked/></span><span aria-hidden="true">${quiz.questions[0].options[checked]}</span></div>`
          : `${checked >= 0 ? badge : ""}<div class="question">${quiz.questions[0].text}</div>${quiz.questions[0].options.map((o, i) => `<label><input type="radio" name="q"${i === checked ? " checked" : ""}/>${o}</label>`).join("")}`;
      const saved = options.savedChoice ?? -1;
      doc.body.insertAdjacentHTML(
        "beforeend",
        `<div role="dialog" aria-label="教材モーダル"><h3>${quiz.title}</h3><section class="exercise"><div class="statement">${quiz.statement}</div><ul><li class="exercise-item">${item(saved)}</li></ul></section><button id="check"${saved >= 0 ? "" : " disabled"}>答え合わせ</button></div>`,
      );
      const section = doc.querySelector("section.exercise")!;
      if (options.unreadable)
        section.querySelector(".statement")!.textContent = "";
      section.addEventListener("change", () => {
        const checked = [...section.querySelectorAll("input")].findIndex(
          (i) => i.checked,
        );
        // Saving the choice re-renders the exercise: its text is briefly
        // missing, then it returns with new inputs and the solved badge.
        section.querySelector(".statement")!.textContent = "";
        setTimeout(() => {
          section.querySelector(".statement")!.textContent = quiz.statement;
          section.querySelector(".exercise-item")!.innerHTML = item(checked);
          doc.querySelector<HTMLButtonElement>("#check")!.disabled = false;
        }, 12000);
      });
    } else if (options.delayed) {
      observation = { kind: "loading" };
      setTimeout(ready, 2000);
    } else ready();
  });
  vi.spyOn(dom, "scope").mockImplementation(() =>
    observation.kind === "list" ? null : (d.window.document.body as any),
  );
  const real = {
    observe: dom.observe.bind(dom),
    apply: dom.apply.bind(dom),
    matches: dom.matches.bind(dom),
  };
  vi.spyOn(dom, "observe").mockImplementation((plan) =>
    live ? real.observe(plan) : observation,
  );
  vi.spyOn(dom, "apply").mockImplementation((o, s) => {
    if (live) real.apply(o, s);
  });
  vi.spyOn(dom, "matches").mockImplementation((o, s) =>
    live ? real.matches(o, s) : true,
  );
  const submit = vi.spyOn(dom, "submit").mockImplementation((button) => {
    if (live && !button.matches(":enabled"))
      throw new Error("Submitted before the answer button was available.");
    live = false;
    d.window.document.querySelector('[role="dialog"]')?.remove();
    observation = { kind: "result", passed: !options.failed };
  });
  const close = vi.spyOn(dom, "close").mockImplementation(() => {
    observation = { kind: "list" };
    d.reconfigure({
      url: `https://www.nnn.ed.nico/courses/1/chapters/${chapter}`,
    });
  });
  const next = vi.spyOn(dom, "nextChapter").mockImplementation(() => {
    chapter++;
    d.reconfigure({
      url: `https://www.nnn.ed.nico/courses/1/chapters/${chapter}`,
    });
    list();
    return true;
  });
  let saved: RunRecord;
  const solve = vi.fn(async () => answer);
  /** Every saved position, oldest first. */
  const saves: RunRecord[] = [];
  const runner = new CourseRunner(
    dom,
    solve,
    async (r) => {
      saved = structuredClone(r);
      saves.push(saved);
      return r;
    },
    () => {},
  );
  const record = newRun({
    course: "/courses/1",
    chapters: Array.from({ length: count }, (_, i) => ({
      path: `/courses/1/chapters/${i + 1}`,
      title: `Chapter ${i + 1}`,
    })),
    originChapter: "/courses/1/chapters/1",
    start: 0,
    scope: "course",
    quizzes: true,
  });
  record.checkpoint.phase = "ready";
  return {
    d,
    dom,
    runner,
    record,
    submit,
    close,
    next,
    open,
    solve,
    saved: () => saved,
    saves,
    setObservation: (o: Observation) => {
      observation = o;
    },
  };
}
async function finish(runner: CourseRunner, run: Promise<void>) {
  // WebCrypto hashes run outside the fake clock. Give the real event loop time
  // to finish them before advancing each simulated page wait.
  for (let i = 0; i < 2000 && runner.running; i++) {
    await realDelay(1);
    await vi.advanceTimersByTimeAsync(5000);
  }
  if (runner.running) {
    runner.pause("Test driver exhausted its bounded clock advances.");
    await run;
    throw new Error(
      "Course runner did not settle within the test driver bound.",
    );
  }
  await run;
}
/**
 * Follow the run through the pages it opens again by itself: each one is a
 * new document whose runner starts from the saved position.
 */
async function finishReopening(
  f: ReturnType<typeof fixture>,
  arrive: () => void = () => {},
  reconcile = false,
) {
  const opened: string[] = [];
  vi.spyOn(f.dom, "navigate").mockImplementation((path) => {
    opened.push(path);
    f.setObservation({ kind: "list" });
    f.d.reconfigure({ url: `https://www.nnn.ed.nico${path}` });
    arrive();
  });
  await finish(f.runner, f.runner.run(f.record, reconcile));
  for (let i = 0; i < 20 && f.saved().status === "running"; i++)
    await finish(
      f.runner,
      f.runner.run(runRecordSchema.parse(structuredClone(f.saved()))),
    );
  return opened;
}
afterEach(() => vi.useRealTimers());
/** A player on a simulated clock. `stuck` says it plays without moving. */
function player(
  options: {
    readyAfter?: number;
    refusals?: number;
    stuck?: boolean;
    /** What frees a stuck clock. */
    freedBy?: "pause" | "seek";
    freezeAt?: number;
    length?: number;
    onEnded?: () => void;
  } = {},
) {
  const opened = Date.now(),
    length = options.length ?? 10;
  let refusals = options.refusals ?? 0,
    stuck = !!options.stuck,
    froze = false,
    time = 0;
  const seeks: number[] = [];
  const video = {
    ended: false,
    paused: true,
    error: null as unknown,
    currentSrc: "blob:lecture",
    playbackRate: 1,
    get readyState() {
      return Date.now() - opened >= (options.readyAfter ?? 0) ? 4 : 0;
    },
    get currentTime() {
      return time;
    },
    set currentTime(value: number) {
      seeks.push(value - time);
      time = value;
      if (options.freedBy === "seek") stuck = false;
    },
    play: vi.fn(async () => {
      if (refusals-- > 0) throw new Error("NotAllowedError");
      video.paused = false;
    }),
    pause: vi.fn(() => {
      video.paused = true;
      if (options.freedBy === "pause") stuck = false;
    }),
  };
  const timer = setInterval(() => {
    if (video.paused || stuck || video.readyState < 3) return;
    time += 0.25;
    if (options.freezeAt && !froze && time >= options.freezeAt)
      froze = stuck = true;
    if (time >= length) {
      video.ended = true;
      clearInterval(timer);
      options.onEnded?.();
    }
  }, 250);
  return { video, seeks, element: video as unknown as HTMLVideoElement };
}
describe("a page that does not go on", () => {
  /** A finished lecture, still open, with its quiz next in the side list. */
  function lectureThenQuiz() {
    vi.useFakeTimers();
    const f = fixture();
    const doc = f.d.window.document;
    doc.querySelector("ul")!.innerHTML =
      "<li><button>Lecture</button>視聴済み</li><li><button>Lecture quiz</button></li>";
    f.d.reconfigure({
      url: "https://www.nnn.ed.nico/courses/1/chapters/1/movie/1",
    });
    Object.assign(f.record.checkpoint, {
      labels: ["Lecture", "Lecture quiz"],
      phase: "advancing",
      completed: 1,
      materialUrl: "/courses/1/chapters/1/movie/1",
    });
    f.setObservation({ kind: "loading" });
    vi.spyOn(f.dom, "materialView").mockReturnValue([doc.body]);
    vi.spyOn(f.dom, "inlineNext").mockImplementation(
      (_plan, i) => doc.querySelectorAll("button")[i],
    );
    const quizAddress = () =>
      f.d.reconfigure({
        url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/1",
      });
    const inline = vi.spyOn(f.dom, "openInline");
    return { f, inline, quizAddress };
  }
  const ready = (): Observation => ({
    kind: "quiz",
    quiz,
    pictures: [],
    inputs: [
      [
        { checked: false, value: "a" },
        { checked: false, value: "b" },
      ],
    ] as HTMLInputElement[][],
    submit: {} as HTMLElement,
  });
  it("opens the chapter again when the quiz after a lecture does not show, and answers it once", async () => {
    // Owner report, 2026-12-30: paused for good on the finished lecture.
    const { f, inline, quizAddress } = lectureThenQuiz();
    inline.mockImplementation(quizAddress);
    const opened = await finishReopening(f);
    expect(opened).toEqual(["/courses/1/chapters/1"]);
    const told = f.saves.find((r) => r.checkpoint.stalls)!;
    expect(told.status).toBe("running");
    expect(told.checkpoint.message).toContain("開き直して続きから進めます");
    expect(told.checkpoint.message).toContain(
      "［opening-next・loading・30/30秒］",
    );
    expect(inline).toHaveBeenCalledOnce();
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    expect(f.saved().checkpoint).toMatchObject({ completed: 2, stalls: 0 });
    f.d.window.close();
  });
  it("knows a quiz after a lecture it could no longer read", async () => {
    const { f, inline, quizAddress } = lectureThenQuiz();
    inline.mockImplementation(() => {
      quizAddress();
      f.setObservation(ready());
    });
    expect(await finishReopening(f)).toEqual([]);
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("does not count time asleep as time the page had", async () => {
    const { f, inline, quizAddress } = lectureThenQuiz();
    inline.mockImplementation(() => {
      quizAddress();
      // The computer sleeps for two hours right after the click.
      vi.setSystemTime(Date.now() + 2 * 3600_000);
      setTimeout(() => f.setObservation(ready()), 10000);
    });
    expect(await finishReopening(f)).toEqual([]);
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("keeps trying with longer waits while the page stays empty", async () => {
    const { f, inline, quizAddress } = lectureThenQuiz();
    inline.mockImplementation(quizAddress);
    const show = f.open.getMockImplementation()!;
    let tries = 0;
    f.open.mockImplementation((plan, i) => {
      show(plan, i);
      if (++tries < 7) f.setObservation({ kind: "loading" });
    });
    expect(await finishReopening(f)).toHaveLength(7);
    const waits = f.saves
      .map((r) => r.checkpoint.message.match(/(\d+(?:秒|分))後に/)?.[1])
      .filter(Boolean);
    expect(waits).toEqual(["15秒", "1分", "2分", "5分", "5分", "5分"]);
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    expect(f.saved().checkpoint.stalls).toBe(0);
    f.d.window.close();
  });
  it("acts at a calm pace and reads the page again after each wait", async () => {
    // Owner report, 2026-12-30: "a bit too fast" since the waits were removed.
    const { f, inline, quizAddress } = lectureThenQuiz();
    const at: Record<string, number> = { start: Date.now() };
    const mark = (name: string) => (at[name] ??= Date.now());
    inline.mockImplementation(() => {
      mark("open");
      quizAddress();
      f.setObservation(ready());
    });
    vi.mocked(f.dom.apply).mockImplementation(() => void mark("choose"));
    const send = f.submit.getMockImplementation()!;
    f.submit.mockImplementation((button) => {
      mark("check");
      send(button);
    });
    const leave = f.close.getMockImplementation()!;
    f.close.mockImplementation(() => {
      mark("leave");
      leave();
    });
    // The page is still busy with the lecture when the wait begins.
    const rows = f.d.window.document.querySelectorAll("button");
    rows[1].disabled = true;
    setTimeout(() => (rows[1].disabled = false), 2000);
    const run = f.runner.run(f.record);
    for (let i = 0; i < 400 && f.runner.running; i++) {
      await realDelay(1);
      await vi.advanceTimersByTimeAsync(100);
    }
    await run;
    expect(f.saved().status).toBe("done");
    expect(at.open - at.start).toBeGreaterThanOrEqual(3000);
    expect(at.choose - at.open).toBeGreaterThanOrEqual(5000);
    expect(at.check - at.choose).toBeGreaterThanOrEqual(3000);
    expect(at.leave - at.check).toBeGreaterThanOrEqual(3000);
    // Calm, not slow: the waits removed in 0.6.47 were about 10 s each.
    expect(at.leave - at.start).toBeLessThan(20000);
    f.d.window.close();
  });
  it("does not press Next again when the student opened the next chapter during the wait", async () => {
    vi.useFakeTimers();
    const f = fixture(3, { completed: true });
    const press = f.next.getMockImplementation()!;
    // Every row is complete, so the wait before the next chapter starts now.
    setTimeout(press, 1000);
    const navigate = vi
      .spyOn(f.dom, "navigate")
      .mockImplementation(() => undefined);
    await finish(f.runner, f.runner.run(f.record));
    expect(navigate).not.toHaveBeenCalled();
    // The student went to chapter 2; the run presses Next once, for chapter 3.
    expect(f.next).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    expect(f.saved().checkpoint).toMatchObject({ skipped: 3, stalls: 0 });
    f.d.window.close();
  });
  it("stays paused when the student pauses during such a wait", async () => {
    const { f, inline, quizAddress } = lectureThenQuiz();
    inline.mockImplementation(quizAddress);
    f.record.checkpoint.stalls = 3;
    const navigate = vi.spyOn(f.dom, "navigate");
    const run = f.runner.run(f.record);
    await vi.advanceTimersByTimeAsync(40000);
    expect(f.saved().checkpoint.message).toContain("2分後に");
    f.runner.pause();
    await run;
    await vi.advanceTimersByTimeAsync(600000);
    expect(navigate).not.toHaveBeenCalled();
    expect(f.saved().status).toBe("paused");
    f.d.window.close();
  });
});
describe("starting a lecture video", () => {
  /** Each opening of the material, and each page load, gets the next player. */
  function lecture(...players: Parameters<typeof player>[0][]) {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.labels = ["Practice"];
    const made: ReturnType<typeof player>[] = [];
    f.open.mockImplementation(() => {
      f.d.reconfigure({
        url: "https://www.nnn.ed.nico/courses/1/chapters/1/movie/1",
      });
      const p = player({
        ...players[Math.min(made.length, players.length - 1)],
        onEnded: () =>
          f.d.window.document.querySelector("li")!.append("視聴済み"),
      });
      made.push(p);
      f.setObservation({ kind: "video", video: p.element });
    });
    const navigate = vi.spyOn(f.dom, "navigate").mockImplementation((path) => {
      f.setObservation({ kind: "list" });
      // Study can redirect a reload of a video back to its chapter.
      f.d.reconfigure({
        url: `https://www.nnn.ed.nico${path.split("/movie/")[0]}`,
      });
    });
    return { ...f, made, navigate };
  }
  const done = (f: ReturnType<typeof lecture>) => {
    expect(f.saved().status).toBe("done");
    expect(f.saved().checkpoint.completed).toBe(1);
    expect(f.made.every((p) => p.video.playbackRate === 1)).toBe(true);
    f.d.window.close();
  };
  it("does not replay a lecture that Study marks as watched during the wait", async () => {
    const f = lecture({});
    setTimeout(
      () => f.d.window.document.querySelector("li")!.append("視聴済み"),
      1000,
    );
    await finish(f.runner, f.runner.run(f.record));
    expect(f.open).not.toHaveBeenCalled();
    expect(f.made).toHaveLength(0);
    expect(f.saved().status).toBe("done");
    expect(f.saved().checkpoint).toMatchObject({ completed: 0, skipped: 1 });
    f.d.window.close();
  });
  it("waits for a player that is ready late", async () => {
    const f = lecture({ readyAfter: 45000 });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.navigate).not.toHaveBeenCalled();
    expect(f.made[0].seeks).toEqual([]);
    done(f);
  });
  it("says the video is playing once it plays, also in the saved run", async () => {
    const f = lecture({ readyAfter: 5000, length: 60 });
    const run = f.runner.run(f.record);
    await vi.advanceTimersByTimeAsync(4000);
    expect(f.runner.record!.checkpoint.message).toBe("Loading the video…");
    await vi.advanceTimersByTimeAsync(10000);
    // Shown live, and what every other view reads from the saved run.
    expect(f.runner.record!.checkpoint.message).toMatch(
      /^Playing the video at normal speed · 0:0\d$/,
    );
    expect(f.saved().checkpoint).toMatchObject({
      phase: "playing",
      message: "Playing the video at normal speed.",
    });
    await finish(f.runner, run);
    done(f);
  });
  it("resumes a paused video in place without going back to the list", async () => {
    const f = lecture({ length: 20 });
    const first = f.runner.run(f.record);
    await vi.advanceTimersByTimeAsync(8000);
    f.runner.pause();
    await first;
    const at = f.made[0].video.currentTime;
    expect(at).toBeGreaterThan(0);
    const paused = structuredClone(f.runner.record!);
    expect(paused.checkpoint.materialUrl).toBe("/courses/1/chapters/1/movie/1");
    const again = f.runner.run(paused, true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.close).not.toHaveBeenCalled();
    expect(f.made[0].video.paused).toBe(false);
    expect(f.made[0].video.currentTime).toBeGreaterThan(at);
    await finish(f.runner, again);
    expect(f.open).toHaveBeenCalledOnce();
    expect(f.navigate).not.toHaveBeenCalled();
    expect(f.made[0].seeks).toEqual([]);
    done(f);
  });
  it.each(["the video", "only the list"])(
    "goes straight to the saved video from another chapter when Study shows %s",
    async (shown) => {
      const f = lecture({});
      Object.assign(f.record.checkpoint, {
        phase: "playing",
        materialUrl: "/courses/1/chapters/1/movie/1",
      });
      f.d.reconfigure({
        url: "https://www.nnn.ed.nico/courses/1/chapters/3",
      });
      f.navigate.mockImplementation(() => {});
      await finish(f.runner, f.runner.run(f.record, true));
      expect(f.navigate).toHaveBeenCalledExactlyOnceWith(
        "/courses/1/chapters/1/movie/1",
      );
      if (shown === "the video") {
        f.open.getMockImplementation()!({} as never, 0);
        f.open.mockClear();
      } else
        f.d.reconfigure({
          url: "https://www.nnn.ed.nico/courses/1/chapters/1",
        });
      await finish(f.runner, f.runner.run(f.saved()));
      expect(f.navigate).toHaveBeenCalledOnce();
      expect(f.open).toHaveBeenCalledTimes(shown === "the video" ? 0 : 1);
      done(f);
    },
  );
  it("opens the chapter when the saved video's own page stays empty", async () => {
    const f = lecture({});
    Object.assign(f.record.checkpoint, {
      phase: "playing",
      materialUrl: "/courses/1/chapters/1/movie/1",
    });
    f.d.reconfigure({
      url: "https://www.nnn.ed.nico/courses/1/chapters/1/movie/1",
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.navigate).toHaveBeenCalledExactlyOnceWith("/courses/1/chapters/1");
    await finish(f.runner, f.runner.run(f.saved()));
    expect(f.open).toHaveBeenCalledOnce();
    done(f);
  });
  it("asks again when the player refuses the first play", async () => {
    const f = lecture({ refusals: 2 });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.made[0].video.play).toHaveBeenCalledTimes(3);
    expect(f.navigate).not.toHaveBeenCalled();
    done(f);
  });
  it.each(["pause", "seek"] as const)(
    "frees a player that says it plays but does not move, by %s",
    async (freedBy) => {
      const f = lecture({ stuck: true, freedBy });
      await finish(f.runner, f.runner.run(f.record));
      expect(f.navigate).not.toHaveBeenCalled();
      // Never a noticeable jump, and none when pause and play were enough.
      expect(f.made[0].seeks).toHaveLength(freedBy === "seek" ? 1 : 0);
      for (const jump of f.made[0].seeks) expect(jump).toBeCloseTo(0.1);
      done(f);
    },
  );
  it("does not take the page's own first seek for playback", async () => {
    const f = lecture({ stuck: true, freedBy: "pause" });
    const run = f.runner.run(f.record);
    await vi.advanceTimersByTimeAsync(3700);
    f.made[0].video.currentTime = 0.1;
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.runner.record!.checkpoint.message).toMatch(
      /has not started moving|Starting the video/,
    );
    await finish(f.runner, run);
    done(f);
  });
  it("frees a video that freezes in the middle and keeps its place", async () => {
    const f = lecture({ freezeAt: 5, freedBy: "seek" });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.made).toHaveLength(1);
    expect(f.made[0].seeks).toHaveLength(1);
    expect(f.made[0].seeks[0]).toBeCloseTo(0.1);
    expect(f.navigate).not.toHaveBeenCalled();
    done(f);
  });
  it("reloads the page once for a stuck player, then plays", async () => {
    const f = lecture({ stuck: true }, {});
    await finish(f.runner, f.runner.run(f.record));
    expect(f.navigate).toHaveBeenCalledExactlyOnceWith(
      "/courses/1/chapters/1/movie/1",
    );
    expect(f.saved()).toMatchObject({
      status: "running",
      checkpoint: {
        phase: "navigating",
        target: "/courses/1/chapters/1/movie/1",
        reloaded: "/courses/1/chapters/1/movie/1",
      },
    });
    // The loaded page's runner continues from the stored record.
    const list = f.d.window.document.body.innerHTML;
    f.d.window.document.body.innerHTML = "";
    setTimeout(() => (f.d.window.document.body.innerHTML = list), 3000);
    const stored = runRecordSchema.parse(JSON.parse(JSON.stringify(f.saved())));
    await finish(f.runner, f.runner.run(stored));
    expect(f.navigate).toHaveBeenCalledOnce();
    expect(f.made).toHaveLength(2);
    expect(f.saved().checkpoint.reloaded).toBe("");
    done(f);
  });
  it.each([
    [{ stuck: true }, "動画が動きませんでした"],
    [{ refusals: Infinity }, "再生を始められませんでした"],
    [{ readyAfter: Infinity }, "読み込めませんでした"],
  ])(
    "pauses with what happened when a reload does not help: %j",
    async (options, reason) => {
      const f = lecture(options);
      await finish(f.runner, f.runner.run(f.record));
      expect(f.saved().checkpoint.message).toContain(reason);
      expect(f.saved().status).toBe("running");
      await finish(f.runner, f.runner.run(f.saved()));
      expect(f.navigate).toHaveBeenCalledOnce();
      expect(f.saved().status).toBe("paused");
      expect(f.saved().checkpoint.message).toContain(reason);
      expect(f.saved().checkpoint.message).toContain(
        "再読み込みしても直りません",
      );
      expect(f.saved().checkpoint.completed).toBe(0);
      f.d.window.close();
    },
  );
  it("leaves a pause the student made alone", async () => {
    const f = lecture({});
    let act = () => {};
    vi.spyOn(f.dom, "onStudentInput").mockImplementation((_, fn) => {
      act = fn;
      return () => {};
    });
    const run = f.runner.run(f.record);
    await vi.advanceTimersByTimeAsync(4000);
    act();
    f.made[0].video.paused = true;
    const asked = f.made[0].video.play.mock.calls.length;
    await finish(f.runner, run);
    expect(f.made[0].video.play).toHaveBeenCalledTimes(asked);
    expect(f.navigate).not.toHaveBeenCalled();
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.message).toContain(
      "ページの操作で動画が一時停止",
    );
    expect(f.saved().checkpoint.message).toContain("Resume saved run");
    f.d.window.close();
  });
  it("plays on after a pause the student did not make", async () => {
    const f = lecture({ length: 60 });
    const run = f.runner.run(f.record);
    for (const at of [4000, 20000]) {
      await vi.advanceTimersByTimeAsync(at);
      expect(f.made[0].video.paused).toBe(false);
      f.made[0].video.paused = true;
    }
    await finish(f.runner, run);
    expect(f.navigate).not.toHaveBeenCalled();
    expect(f.made[0].seeks).toEqual([]);
    done(f);
  });
  it("follows a player that Study builds again during playback", async () => {
    const f = lecture({ length: 60 });
    const run = f.runner.run(f.record);
    await vi.advanceTimersByTimeAsync(5000);
    const again = player({
      onEnded: () =>
        f.d.window.document.querySelector("li")!.append("視聴済み"),
    });
    f.setObservation({ kind: "loading" });
    await vi.advanceTimersByTimeAsync(2000);
    f.setObservation({ kind: "video", video: again.element });
    await finish(f.runner, run);
    expect(f.navigate).not.toHaveBeenCalled();
    done(f);
  });
  it("keeps the student's pause while the player is starting again", async () => {
    const f = lecture({ length: 60 });
    let act = () => {};
    vi.spyOn(f.dom, "onStudentInput").mockImplementation((_, fn) => {
      act = fn;
      return () => {};
    });
    const run = f.runner.run(f.record);
    await vi.advanceTimersByTimeAsync(4000);
    const { video } = f.made[0];
    let refuse = (_: Error) => {};
    video.play.mockImplementation(() => {
      video.paused = false;
      return new Promise<void>((_, no) => (refuse = no));
    });
    video.paused = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(video.paused).toBe(false);
    act();
    video.paused = true;
    refuse(new Error("AbortError"));
    await finish(f.runner, run);
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.message).toContain("ページの操作");
    f.d.window.close();
  });
  it("does not follow a player that is rebuilt forever before it starts", async () => {
    const f = lecture({ readyAfter: Infinity });
    const timer = setInterval(() => {
      if (f.made.length)
        f.setObservation({
          kind: "video",
          video: player({ readyAfter: Infinity }).element,
        });
    }, 10000);
    await finish(f.runner, f.runner.run(f.record));
    clearInterval(timer);
    expect(f.navigate).toHaveBeenCalledOnce();
    f.d.window.close();
  });
  it("gives up with a reason when the video is paused every time", async () => {
    const f = lecture({ length: 600 });
    const timer = setInterval(() => {
      for (const p of f.made)
        if (p.video.currentTime % 5 > 3) p.video.paused = true;
    }, 500);
    await finish(f.runner, f.runner.run(f.record));
    expect(f.navigate).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("running");
    await finish(f.runner, f.runner.run(f.saved()));
    clearInterval(timer);
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.message).toContain("何度も一時停止");
    expect(f.navigate).toHaveBeenCalledOnce();
    f.d.window.close();
  });
});
describe("retrying a wrong quiz answer", () => {
  /** A quiz page that grades what the runner fills in. */
  function site(
    options: string[],
    correct: string,
    how: { control?: boolean; reorder?: boolean; kind?: "word" } = {},
  ) {
    vi.useFakeTimers();
    const f = fixture();
    const sent: string[] = [];
    let shown = options,
      picked = "";
    const show = () => {
      if (how.reorder && sent.length) shown = [...shown.slice(1), shown[0]];
      f.setObservation({
        kind: "quiz",
        pictures: [],
        quiz: {
          ...quiz,
          questions: [
            {
              ...quiz.questions[0],
              kind: how.kind ?? "single",
              options: how.kind ? [] : shown,
            },
          ],
        },
        inputs: [
          shown.map(() => ({ checked: false, value: "" })),
        ] as HTMLInputElement[][],
        submit: {} as HTMLElement,
      });
    };
    f.open.mockImplementation(() => {
      f.d.reconfigure({
        url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/1",
      });
      if (sent.length) f.setObservation({ kind: "result", passed: false });
      else show();
    });
    vi.spyOn(f.dom, "apply").mockImplementation((_, s) => {
      picked = s.answers[0].text || shown[s.answers[0].choices[0] - 1];
    });
    // Study's own button; the real retryButton() has to recognize it.
    const again = f.d.window.document.createElement("button");
    again.textContent = "再受講する";
    again.getClientRects = () => [{}] as unknown as DOMRectList;
    f.d.window.document.body.append(again);
    vi.spyOn(f.dom, "resultControls").mockImplementation(() =>
      how.control === false ? [] : [again],
    );
    f.submit.mockImplementation((button) => {
      if (button === again) return show();
      sent.push(picked);
      f.setObservation({ kind: "result", passed: picked === correct });
    });
    f.solve.mockImplementation(async () => ({
      ...answer,
      answers: [
        how.kind
          ? { id: "q1", choices: [], text: "wrong" }
          : { id: "q1", choices: [2], text: "" },
      ],
    }));
    return { ...f, sent };
  }
  it.each([false, true])(
    "reaches the right one of four choices, each tried once (reordered: %s)",
    async (reorder) => {
      const f = site(["a", "b", "c", "d"], "d", { reorder });
      await finish(f.runner, f.runner.run(f.record));
      expect(f.sent[0]).toBe("b");
      expect(f.sent.at(-1)).toBe("d");
      expect(new Set(f.sent).size).toBe(f.sent.length);
      expect(f.solve).toHaveBeenCalledOnce();
      expect(f.saved()).toMatchObject({
        status: "done",
        checkpoint: { completed: 1 },
      });
      expect(f.saved().checkpoint.notices.some((n) => n.failed)).toBe(false);
      f.d.window.close();
    },
  );
  it("exports each try in the words the student saw, though the choices moved", async () => {
    const f = site(["a", "b", "c", "d"], "d", { reorder: true });
    await finish(f.runner, f.runner.run(f.record));
    let log: QuizLog | undefined;
    f.saves.forEach((next, i) => {
      if (i) log = logQuiz(f.saves[i - 1], next, log) ?? log;
    });
    const text = quizMarkdown(log!);
    const shown = [
      ...text.matchAll(/^- Answer \d+ \((.+?)\): (?:\d+\. )?(.)$/gm),
    ];
    expect(shown.map((m) => [m[2], m[1]])).toEqual(
      f.sent.map((s) => [s, s === "d" ? "passed" : "not passed"]),
    );
    // A number is only given where it fits the list of choices above it.
    const list = [...text.matchAll(/^(\d)\. (.)$/gm)].map((m) => m[1] + m[2]);
    for (const m of text.matchAll(/: (\d)\. (.)$/gm))
      expect(list).toContain(m[1] + m[2]);
    f.d.window.close();
  });
  it("stops after five retries, records the quiz and goes on", async () => {
    const f = site([..."abcdefgh"], "h");
    await finish(f.runner, f.runner.run(f.record));
    expect(f.sent).toEqual(["b", "a", "c", "d", "e", "f"]);
    expect(f.saved().status).toBe("done");
    expect(f.saved().checkpoint.notices).toMatchObject([
      { failed: true, detail: expect.stringContaining("6通りの答え") },
    ]);
    f.d.window.close();
  });
  it("records the quiz and goes on when Study offers no other try", async () => {
    const f = site(["a", "b", "c", "d"], "d", { control: false });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.sent).toEqual(["b"]);
    expect(f.saved().status).toBe("done");
    expect(f.saved().checkpoint.notices).toMatchObject([
      { failed: true, detail: expect.stringContaining("もう一度開けません") },
    ]);
    f.d.window.close();
  });
  it.each([undefined, "unsure"] as const)(
    "records a wrong written answer without repeating it, and goes on (%s)",
    async (basis) => {
      const f = site([], "right", { kind: "word" });
      f.solve.mockResolvedValue({
        ...answer,
        certain: !basis,
        answers: [{ id: "q1", choices: [], text: "wrong" }],
        ...(basis ? { basis } : {}),
      });
      await finish(f.runner, f.runner.run(f.record));
      expect(f.sent).toEqual(["wrong"]);
      expect(f.saved().status).toBe("done");
      expect(f.saved().checkpoint.notices).toMatchObject([
        { failed: true, basis: basis ?? "confident" },
      ]);
      f.d.window.close();
    },
  );
  it.each([true, false])(
    "does not count an answer that was never sent as wrong (reconcile %s)",
    async (reconcile) => {
      const f = site(["a", "b", "c", "d"], "a");
      Object.assign(f.record.checkpoint, {
        phase: "submitting",
        sent: false,
        labels: ["Practice"],
        materialUrl: "/courses/1/chapters/1/exercise/1",
        quiz: {
          ...quiz,
          questions: [{ ...quiz.questions[0], options: ["a", "b", "c", "d"] }],
        },
        answer: { ...answer, answers: [{ id: "q1", choices: [1], text: "" }] },
        wrong: { url: "/courses/1/chapters/1/exercise/1", answers: [["b"]] },
      });
      f.sent.push("b");
      await finish(f.runner, f.runner.run(f.record, reconcile));
      expect(f.sent).toEqual(["b", "a"]);
      expect(f.saved().status).toBe("done");
      f.d.window.close();
    },
  );
  it("submits nothing more once the tries are used up", async () => {
    const f = site([..."abcdefgh"], "h");
    Object.assign(f.record.checkpoint, {
      labels: ["Practice"],
      wrong: {
        url: "/courses/1/chapters/1/exercise/1",
        answers: [..."bacdef"].map((x) => [x]),
      },
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.sent).toEqual([]);
    expect(f.saved().checkpoint.notices).toMatchObject([{ failed: true }]);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("forgets a failure once the student has passed the quiz", async () => {
    vi.useFakeTimers();
    const f = fixture(1, { completed: true });
    const url = "/courses/1/chapters/1/exercise/1";
    Object.assign(f.record.checkpoint, {
      phase: "ready",
      labels: ["Practice"],
      materialUrl: url,
      notices: [{ title: "Q", basis: "guess", detail: "", url, failed: true }],
    });
    f.open.mockImplementation(() => {});
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.saved().status).toBe("done");
    expect(f.saved().checkpoint.notices).toEqual([]);
    f.d.window.close();
  });
  it("never repeats a wrong choice after an interruption", async () => {
    const f = site(["a", "b", "c", "d"], "d");
    // Pause when the second rejected answer has been recorded, before
    // the next attempt. There is no pacing timer to advance between retries.
    const submit = f.submit.getMockImplementation()!;
    let interrupted = false;
    f.submit.mockImplementation((button) => {
      if (f.sent.length === 2 && !interrupted) {
        interrupted = true;
        f.runner.pause();
      } else submit(button);
    });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.sent).toEqual(["b", "a"]);
    const stored = runRecordSchema.parse(JSON.parse(JSON.stringify(f.saved())));
    expect(stored.status).toBe("paused");
    await finish(f.runner, f.runner.run(stored, true));
    expect(f.sent).toEqual(["b", "a", "c", "d"]);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
});
describe("course continuation and checkpoints", () => {
  it("reconciles a stale checkpoint with the current reordered list and official completion", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.labels = ["Old name", "Practice"];
    f.record.checkpoint.index = 0;
    f.d.window.document
      .querySelector("ul")!
      .insertAdjacentHTML(
        "afterbegin",
        "<li><button>Previously finished</button>合格</li>",
      );
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.open).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ labels: ["Previously finished", "Practice"] }),
      1,
    );
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("preserves the retry budget when resuming the same question", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.phase = "solving";
    f.record.checkpoint.labels = ["Practice"];
    f.record.checkpoint.question = await questionHash(quiz);
    const retries = {
      primary: { failures: 2, until: 123456, exhausted: false },
    };
    f.record.checkpoint.retries = structuredClone(retries);
    let retryAtSolve: RunRecord["checkpoint"]["retries"] | undefined;
    f.solve.mockImplementation(async () => {
      retryAtSolve = structuredClone(f.runner.record!.checkpoint.retries);
      throw new Error("Stop after observing retries.");
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(retryAtSolve).toEqual(retries);
    // A failed AI answer on a single-choice quiz no longer stops the run.
    expect(f.saved().checkpoint.notices.at(-1)?.basis).toBe("guess");
    f.d.window.close();
  });
  it("keeps the user-selected start when the list is reordered", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.plan.start = 1;
    f.record.checkpoint.labels = ["Excluded", "Practice"];
    f.record.checkpoint.index = 1;
    f.d.window.document
      .querySelector("ul")!
      .insertAdjacentHTML(
        "beforeend",
        "<li><button>Excluded</button>合格</li>",
      );
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.open).toHaveBeenCalledExactlyOnceWith(expect.anything(), 0);
    expect(f.saved().plan.start).toBe(0);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("returns to the saved chapter after progress elsewhere, preserving the reconciliation across navigation", async () => {
    vi.useFakeTimers();
    const f = fixture(3, { completed: true });
    f.record.checkpoint.labels = ["Practice"];
    f.d.reconfigure({ url: "https://www.nnn.ed.nico/courses/1/chapters/3" });
    const navigate = vi.spyOn(f.dom, "navigate").mockImplementation(() => {});
    await finish(f.runner, f.runner.run(f.record, true));
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/courses/1/chapters/1");
    expect(f.saved().checkpoint).toMatchObject({
      phase: "navigating",
      reconciling: true,
      reconcilePhase: "ready",
    });
    expect(f.open).not.toHaveBeenCalled();
    f.d.reconfigure({ url: "https://www.nnn.ed.nico/courses/1/chapters/1" });
    await finish(f.runner, f.runner.run(f.saved()));
    expect(f.saved().status).toBe("done");
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.next).toHaveBeenCalledTimes(2);
    f.d.window.close();
  });
  it("reconciles an uncertain submission after reordering without submitting it again", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.phase = "submitting";
    f.record.checkpoint.labels = ["Other", "Practice"];
    f.record.checkpoint.index = 1;
    f.record.checkpoint.materialUrl = "/courses/1/chapters/1/exercise/1";
    f.d.reconfigure({
      url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/1",
    });
    f.setObservation({ kind: "result", passed: true });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.solve).not.toHaveBeenCalled();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("preserves a pending submission through a navigation and schema reload", async () => {
    vi.useFakeTimers();
    const f = fixture(2);
    f.record.checkpoint.phase = "submitting";
    f.record.checkpoint.labels = ["Practice"];
    f.record.checkpoint.materialUrl = "/courses/1/chapters/1/exercise/1";
    f.d.reconfigure({ url: "https://www.nnn.ed.nico/courses/1/chapters/2" });
    vi.spyOn(f.dom, "navigate").mockImplementation(() => {});
    await finish(f.runner, f.runner.run(f.record, true));
    const restored = runRecordSchema.parse(
      JSON.parse(JSON.stringify(f.saved())),
    );
    expect(restored.checkpoint).toMatchObject({
      phase: "navigating",
      reconciling: true,
      reconcilePhase: "submitting",
    });
    f.d.reconfigure({ url: "https://www.nnn.ed.nico/courses/1/chapters/1" });
    f.open.mockImplementationOnce(() => {
      f.d.reconfigure({
        url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/1",
      });
      f.setObservation({ kind: "result", passed: true });
    });
    await finish(f.runner, f.runner.run(restored));
    // One later chapter may submit; the uncertain original submission must not.
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.saved().checkpoint.attempts).toBeGreaterThanOrEqual(0);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("closes a different material opened during the pause and continues from the official list", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.phase = "playing";
    f.record.checkpoint.labels = ["Practice"];
    f.d.window.document
      .querySelector("ul")!
      .insertAdjacentHTML(
        "afterbegin",
        "<li><button>Finished elsewhere</button>視聴済み</li>",
      );
    f.d.reconfigure({
      url: "https://www.nnn.ed.nico/courses/1/chapters/1/movie/42",
    });
    f.setObservation({
      kind: "video",
      video: { pause: vi.fn() } as unknown as HTMLVideoElement,
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.close).toHaveBeenCalled();
    expect(f.open).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ labels: ["Finished elsewhere", "Practice"] }),
      1,
    );
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("goes to the saved chapter directly from an unrelated open material", async () => {
    vi.useFakeTimers();
    const f = fixture(3, { completed: true });
    f.record.checkpoint.labels = ["Practice"];
    f.d.reconfigure({
      url: "https://www.nnn.ed.nico/courses/1/chapters/3/movie/42",
    });
    f.setObservation({
      kind: "video",
      video: { pause: vi.fn() } as unknown as HTMLVideoElement,
    });
    f.close.mockImplementation(() => {
      f.setObservation({ kind: "list" });
      f.d.reconfigure({ url: "https://www.nnn.ed.nico/courses/1/chapters/3" });
    });
    const navigate = vi.spyOn(f.dom, "navigate").mockImplementation(() => {});
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.close).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/courses/1/chapters/1");
    expect(f.saved().checkpoint).toMatchObject({
      reconciling: true,
      phase: "navigating",
    });
    expect(f.open).not.toHaveBeenCalled();
    f.d.window.close();
  });
  it("accepts an official completion of a pending submission made elsewhere without reopening it", async () => {
    vi.useFakeTimers();
    const f = fixture(1, { completed: true });
    f.record.checkpoint.phase = "submitting";
    f.record.checkpoint.labels = ["Practice"];
    f.record.checkpoint.materialUrl = "/courses/1/chapters/1/exercise/1";
    f.d.reconfigure({
      url: "https://www.nnn.ed.nico/courses/1/chapters/1/movie/42",
    });
    f.setObservation({
      kind: "video",
      video: { pause: vi.fn() } as unknown as HTMLVideoElement,
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.close).toHaveBeenCalledOnce();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("never treats a different open result as the pending submission", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.phase = "submitting";
    f.record.checkpoint.labels = ["Practice"];
    f.record.checkpoint.materialUrl = "/courses/1/chapters/1/exercise/1";
    f.d.reconfigure({
      url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/99",
    });
    f.setObservation({ kind: "result", passed: true });
    await finishReopening(f, undefined, true);
    expect(f.close).toHaveBeenCalledOnce();
    // Looked up once, then twice more on a page opened again.
    expect(f.open).toHaveBeenCalledTimes(3);
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.saved().status).toBe("paused");
    f.d.window.close();
  });
  it("reaches the first unfinished material after completed chapters", async () => {
    vi.useFakeTimers();
    const f = fixture(3, { completed: true });
    f.record.checkpoint.labels = ["Practice"];
    const next = f.next.getMockImplementation()!;
    let transitions = 0;
    f.next.mockImplementation(() => {
      const result = next();
      if (++transitions === 2)
        f.d.window.document.querySelector("li")!.lastChild!.remove();
      return result;
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.next).toHaveBeenCalledTimes(2);
    expect(f.open).toHaveBeenCalledOnce();
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("pauses if a pending submission is no longer uniquely identifiable", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.phase = "submitting";
    f.record.checkpoint.labels = ["Practice"];
    f.d.window.document
      .querySelector("ul")!
      .insertAdjacentHTML("beforeend", "<li><button>Practice</button></li>");
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.reconcilePhase).toBe("submitting");
    expect(f.saved().checkpoint.message).toContain("見分けられない");
    expect(f.open).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    f.d.window.close();
  });
  it("does not replay an uncertain completion when the official marker is absent", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.phase = "opening-next";
    f.record.checkpoint.labels = ["Practice"];
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.message).toContain("まだ完了になっていない");
    expect(f.open).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    f.d.window.close();
  });
  it("checks a saved quiz result with duplicate titles and continues without resubmitting it", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.d.window.document.querySelector("ul")!.innerHTML =
      "<li><button>Practice</button>視聴済み</li><li><button>Practice</button></li><li><button>Practice</button></li>";
    Object.assign(f.record.checkpoint, {
      phase: "opening-next",
      labels: ["Practice", "Practice", "Practice"],
      index: 1,
      materialUrl: "/courses/1/chapters/1/exercise/1",
      completed: 1,
    });
    f.open.mockImplementationOnce(() => {
      f.d.reconfigure({
        url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/1",
      });
      f.setObservation({ kind: "result", passed: true });
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.open.mock.calls.map((call) => call[1])).toEqual([1, 2]);
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.saved().checkpoint.completed).toBe(2);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("stops when the saved quiz result does not match its URL or pass", async () => {
    vi.useFakeTimers();
    const f = fixture();
    Object.assign(f.record.checkpoint, {
      phase: "advancing",
      labels: ["Practice"],
      index: 0,
      materialUrl: "/courses/1/chapters/1/exercise/1",
    });
    f.open.mockImplementationOnce(() => {
      f.d.reconfigure({
        url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/99",
      });
      f.setObservation({ kind: "result", passed: true });
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.saved().status).toBe("paused");
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.solve).not.toHaveBeenCalled();
    f.d.window.close();
  });
  it("does not rewind before an unchanged saved position when older quizzes lack list markers", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.d.window.document.querySelector("ul")!.innerHTML =
      "<li><button>Earlier quiz</button></li><li><button>Practice</button></li>";
    f.record.checkpoint.labels = ["Earlier quiz", "Practice"];
    f.record.checkpoint.index = 1;
    f.record.checkpoint.phase = "ready";
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.open.mock.calls.map((call) => call[1])).toEqual([1]);
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it.each([0, 1])(
    "does not skip newly added work at or before an old end (%i)",
    async (index) => {
      vi.useFakeTimers();
      const f = fixture();
      f.record.checkpoint.labels = ["Practice"];
      f.record.checkpoint.index = index;
      f.d.window.document.querySelector("ul")!.innerHTML =
        "<li><button>New material</button></li><li><button>Practice</button>合格</li>";
      await finish(f.runner, f.runner.run(f.record, true));
      expect(f.open.mock.calls.map((call) => call[1])).toEqual([0]);
      expect(f.saved().status).toBe("done");
      f.d.window.close();
    },
  );
  it("checks newly inserted work before an already confirmed saved material", async () => {
    vi.useFakeTimers();
    const f = fixture();
    Object.assign(f.record.checkpoint, {
      labels: ["Practice"],
      phase: "advancing",
      completed: 1,
      materialUrl: "/courses/1/chapters/1/exercise/1",
    });
    f.d.window.document.querySelector("ul")!.innerHTML =
      "<li><button>New material</button></li><li><button>Practice</button>合格</li>";
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.open.mock.calls.map((call) => call[1])).toEqual([0]);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it.each(["submitting", "advancing"] as const)(
    "does not map a removed duplicate onto its remaining sibling (%s)",
    async (phase) => {
      vi.useFakeTimers();
      const f = fixture(1, { completed: true });
      Object.assign(f.record.checkpoint, {
        phase,
        labels: ["Practice", "Practice"],
        index: 1,
        materialUrl: "/courses/1/chapters/1/exercise/2",
      });
      await finish(f.runner, f.runner.run(f.record, true));
      expect(f.saved().status).toBe("paused");
      expect(f.saved().checkpoint.reconciling).toBe(true);
      expect(f.submit).not.toHaveBeenCalled();
      expect(f.open).not.toHaveBeenCalled();
      f.d.window.close();
    },
  );
  it.each(["submitting", "advancing", "ready"] as const)(
    "does not borrow a same-named sibling's completion marker (%s)",
    async (phase) => {
      vi.useFakeTimers();
      const f = fixture();
      f.d.window.document.querySelector("ul")!.innerHTML =
        "<li><button>Practice</button>合格</li><li><button>Practice</button></li>";
      Object.assign(f.record.checkpoint, {
        phase,
        labels: ["Practice", "Practice"],
        index: 0,
        materialUrl: "/courses/1/chapters/1/exercise/2",
      });
      f.open.mockImplementation(() => {
        f.d.reconfigure({
          url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/1",
        });
        f.setObservation({ kind: "result", passed: true });
      });
      await finish(f.runner, f.runner.run(f.record, true));
      expect(f.saved().status).toBe("paused");
      expect(f.saved().checkpoint.message).toContain("並びが前回と違う");
      expect(f.saved().checkpoint.completed).toBe(0);
      expect(f.solve).not.toHaveBeenCalled();
      expect(f.submit).not.toHaveBeenCalled();
      f.d.window.close();
    },
  );
  it("preserves the URL and retry budget of the same duplicate quiz on resume", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.d.window.document.querySelector("ul")!.innerHTML =
      "<li><button>Practice</button></li><li><button>Practice</button></li>";
    const retries = { primary: { failures: 2, until: 0, exhausted: false } };
    Object.assign(f.record.checkpoint, {
      phase: "solving",
      labels: ["Practice", "Practice"],
      index: 1,
      materialUrl: "/courses/1/chapters/1/exercise/1",
      question: await questionHash(quiz),
      retries,
    });
    f.solve.mockImplementation(async () => {
      expect(f.runner.record!.checkpoint.retries).toEqual(retries);
      expect(f.runner.record!.checkpoint.materialUrl).toBe(
        "/courses/1/chapters/1/exercise/1",
      );
      throw new Error("Reached the same quiz.");
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.open.mock.calls.map((call) => call[1])).toEqual([1]);
    expect(f.solve).toHaveBeenCalledOnce();
    expect(f.saved().checkpoint.notices.at(-1)?.basis).toBe("guess");
    f.d.window.close();
  });
  it("records a failed fallback pick, goes on and never submits that quiz again", async () => {
    vi.useFakeTimers();
    const f = fixture(2, { failed: true });
    f.solve.mockRejectedValue(new Error("AI is not set up."));
    f.d.window.document
      .querySelector("ul")!
      .insertAdjacentHTML("beforeend", "<li><button>Second</button></li>");
    await finish(f.runner, f.runner.run(f.record));
    const c = f.saved().checkpoint;
    expect(f.saved().status).toBe("done");
    // Both choices are tried. The synthetic site gives every quiz of a
    // chapter the same address, so the second row is recognized as the
    // failed one and not submitted.
    expect(f.submit).toHaveBeenCalledTimes(4);
    expect(c.completed).toBe(0);
    expect(c.notices.map((n) => [n.basis, n.failed, n.url])).toEqual([
      ["guess", true, "/courses/1/chapters/1/exercise/1"],
      ["guess", true, "/courses/1/chapters/2/exercise/1"],
    ]);
    expect(c.message).toContain("2 quizzes were not passed");
    f.d.window.close();
  });
  it("records a failed fallback pick found after an interrupted submission", async () => {
    vi.useFakeTimers();
    const f = fixture(1, { failed: true });
    Object.assign(f.record.checkpoint, {
      phase: "submitting",
      labels: ["Practice"],
      materialUrl: "/courses/1/chapters/1/exercise/1",
      quiz,
      answer: { ...answer, certain: false, basis: "guess" },
    });
    f.open.mockImplementation(() => {
      f.d.reconfigure({
        url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/1",
      });
      f.setObservation({ kind: "result", passed: false });
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.saved().status).toBe("done");
    // Study never offered the quiz again.
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.saved().checkpoint.notices).toMatchObject([{ failed: true }]);
    f.d.window.close();
  });
  it("resumes after a recorded failure without opening that quiz again", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.d.window.document
      .querySelector("ul")!
      .insertAdjacentHTML("beforeend", "<li><button>Second</button></li>");
    const url = "/courses/1/chapters/1/exercise/9";
    Object.assign(f.record.checkpoint, {
      phase: "advancing",
      labels: ["Practice", "Second"],
      materialUrl: url,
      notices: [
        { title: "Practice", basis: "guess", detail: "", url, failed: true },
      ],
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.open.mock.calls.map((call) => call[1])).toEqual([1]);
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it.each([undefined, "unsure", "excerpts"] as const)(
    "tries another choice after a wrong answer the AI gave, then goes on (%s)",
    async (basis) => {
      vi.useFakeTimers();
      const f = fixture(1, { failed: true });
      f.solve.mockResolvedValue({
        ...answer,
        certain: !basis,
        ...(basis ? { basis } : {}),
      });
      await finish(f.runner, f.runner.run(f.record));
      expect(f.saved().status).toBe("done");
      expect(f.saved().checkpoint.notices).toMatchObject([{ failed: true }]);
      expect(f.saved().checkpoint.wrong!.answers).toEqual([["4"], ["3"]]);
      expect(f.solve).toHaveBeenCalledOnce();
      expect(f.submit).toHaveBeenCalledTimes(2);
      f.d.window.close();
    },
  );
  it("does not resubmit an uncertain duplicate quiz after multiple resumes", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.d.window.document.querySelector("ul")!.innerHTML =
      "<li><button>Practice</button></li><li><button>Practice</button></li>";
    Object.assign(f.record.checkpoint, {
      phase: "submitting",
      labels: ["Practice", "Practice"],
      index: 1,
      materialUrl: "/courses/1/chapters/1/exercise/1",
    });
    await finishReopening(f, undefined, true);
    const restored = runRecordSchema.parse(
      JSON.parse(JSON.stringify(f.saved())),
    );
    expect(restored.status).toBe("paused");
    f.record = restored;
    await finishReopening(f, undefined, true);
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.phase).toBe("submitting");
    expect(f.solve).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    f.d.window.close();
  });
  it("continues past a confirmed duplicate without rescanning older unmarked quizzes", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.d.window.document.querySelector("ul")!.innerHTML =
      "<li><button>Practice</button></li><li><button>Practice</button>合格</li><li><button>Next</button></li>";
    Object.assign(f.record.checkpoint, {
      phase: "advancing",
      labels: ["Practice", "Practice", "Next"],
      index: 1,
      materialUrl: "/courses/1/chapters/1/exercise/1",
      completed: 1,
    });
    f.open.mockImplementationOnce(() => {
      f.d.reconfigure({
        url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/1",
      });
      f.setObservation({ kind: "result", passed: true });
    });
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.open.mock.calls.map((call) => call[1])).toEqual([1, 2]);
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it.each(["content", "route"])(
    "waits for delayed %s during a direct material transition",
    async (delayed) => {
      vi.useFakeTimers();
      const f = fixture();
      f.d.window.document
        .querySelector("ul")!
        .insertAdjacentHTML(
          "beforeend",
          "<li><button>Next practice</button></li>",
        );
      f.record.checkpoint.labels = ["Practice", "Next practice"];
      const originalView = f.d.window.document.body;
      let view: Element = originalView;
      vi.spyOn(f.dom, "materialView").mockImplementation(() => [view]);
      vi.spyOn(f.dom, "inlineNext").mockImplementation((_plan, index) =>
        index === 1 ? f.d.window.document.querySelectorAll("button")[1] : null,
      );
      const inline = vi.spyOn(f.dom, "openInline").mockImplementation(() => {
        expect(f.saved().checkpoint).toMatchObject({
          completed: 1,
          phase: "opening-next",
          index: 0,
        });
        const navigate = () =>
          f.d.reconfigure({
            url: "https://www.nnn.ed.nico/courses/1/chapters/1/exercise/2",
          });
        const render = () => {
          view = f.d.window.document.createElement("section");
          f.setObservation({
            kind: "quiz",
            quiz: { ...quiz, title: "Next practice" },
            pictures: [],
            inputs: [
              [
                { checked: false, value: "a" },
                { checked: false, value: "b" },
              ],
            ] as HTMLInputElement[][],
            submit: {} as HTMLElement,
          });
        };
        // Study can replace the iframe and update the outer URL independently.
        const [first, last] =
          delayed === "content" ? [navigate, render] : [render, navigate];
        first();
        setTimeout(() => {
          expect(f.saved().checkpoint).toMatchObject({
            completed: 1,
            phase: "opening-next",
            index: 0,
          });
          expect(f.solve).toHaveBeenCalledOnce();
          last();
        }, 12000);
      });
      await finish(f.runner, f.runner.run(f.record));
      expect(inline).toHaveBeenCalledOnce();
      expect(f.open).toHaveBeenCalledOnce();
      expect(f.close).toHaveBeenCalledOnce(); // Only at the end of the chapter.
      expect(f.submit).toHaveBeenCalledTimes(2);
      expect(f.saved().checkpoint.completed).toBe(2);
      expect(f.saved().status).toBe("done");
      f.d.window.close();
    },
  );
  it("confirms the next video that Study opens in the quiz's own modal", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.d.window.document
      .querySelector("ul")!
      .insertAdjacentHTML("beforeend", "<li><button>Next video</button></li>");
    f.record.checkpoint.labels = ["Practice", "Next video"];
    // The modal stays mounted and a video has no material frame: the view
    // the runner compares does not change when the side list opens it.
    const modal = f.d.window.document.body;
    vi.spyOn(f.dom, "materialView").mockImplementation(() => [modal]);
    vi.spyOn(f.dom, "inlineNext").mockImplementation((_plan, index) =>
      index === 1 ? f.d.window.document.querySelectorAll("button")[1] : null,
    );
    const video = {
      ended: false,
      paused: false,
      currentTime: 0,
      currentSrc: "blob:next",
      error: null,
      play: vi.fn(async () => {
        setTimeout(() => {
          video.currentTime = 2;
          video.ended = true;
          f.d.window.document.querySelectorAll("li")[1].append("視聴済み");
        }, 1000);
      }),
      pause: vi.fn(),
    };
    const inline = vi.spyOn(f.dom, "openInline").mockImplementation(() => {
      f.d.reconfigure({
        url: "https://www.nnn.ed.nico/courses/1/chapters/1/movie/2",
      });
      f.setObservation({
        kind: "video",
        video: video as unknown as HTMLVideoElement,
      });
    });
    await finish(f.runner, f.runner.run(f.record));
    expect(inline).toHaveBeenCalledOnce();
    expect(video.play).toHaveBeenCalledOnce();
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().checkpoint.completed).toBe(2);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("does not repeat an interrupted direct transition or double-count completion", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.labels = ["Practice", "Next practice"];
    f.record.checkpoint.phase = "opening-next";
    f.record.checkpoint.completed = 1;
    f.record.checkpoint.materialUrl = "/courses/1/chapters/1/exercise/1";
    f.setObservation({ kind: "result", passed: true });
    const inline = vi.spyOn(f.dom, "openInline");
    await finish(f.runner, f.runner.run(f.record));
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.completed).toBe(1);
    expect(f.saved().checkpoint.phase).toBe("opening-next");
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.close).not.toHaveBeenCalled();
    expect(inline).not.toHaveBeenCalled();
    f.d.window.close();
  });
  it("keeps the result open when the next material remains officially locked", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.labels = ["Practice", "Locked practice"];
    f.record.checkpoint.phase = "passed";
    f.d.window.document
      .querySelector("ul")!
      .insertAdjacentHTML(
        "beforeend",
        "<li><button disabled>Locked practice</button></li>",
      );
    f.setObservation({ kind: "result", passed: true });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.completed).toBe(1);
    expect(f.saved().checkpoint.message).toContain("まだ開けない");
    expect(f.close).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    f.d.window.close();
  });
  it("reconciles an interrupted direct transition from the list without replaying the completed material", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.labels = ["Practice", "Next practice"];
    f.d.window.document
      .querySelector("ul")!
      .insertAdjacentHTML(
        "beforeend",
        "<li><button>Next practice</button></li>",
      );
    f.record.checkpoint.phase = "opening-next";
    f.record.checkpoint.completed = 1;
    await finish(f.runner, f.runner.run(f.record));
    expect(f.open).toHaveBeenCalledExactlyOnceWith(expect.anything(), 1);
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.saved().checkpoint.completed).toBe(2);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("crosses a completed row in a whole chapter without a list round trip", async () => {
    if (!process.env.CHAPTER_BENCH) vi.useFakeTimers();
    const f = fixture();
    const doc = f.d.window.document;
    doc
      .querySelector("ul")!
      .insertAdjacentHTML(
        "beforeend",
        "<li><button>Prior</button>合格</li><li><button>Next</button></li>",
      );
    const chapter = f.record.checkpoint.chapter;
    const routes = [chapter];
    const open = f.open.getMockImplementation()!;
    const enter = (plan: Parameters<typeof open>[0], i: number) => {
      open(plan, i);
      routes.push(chapter + "/exercise/" + (i + 1));
      f.d.reconfigure({ url: "https://www.nnn.ed.nico" + routes.at(-1) });
    };
    f.open.mockImplementation(enter);
    const close = f.close.getMockImplementation()!;
    f.close.mockImplementation(() => {
      routes.push(chapter);
      close();
    });
    vi.spyOn(f.dom, "inlineNext").mockImplementation(
      (_, i) => doc.querySelectorAll("button")[i],
    );
    vi.spyOn(f.dom, "openInline").mockImplementation(enter);
    const start = performance.now();
    const run = f.runner.run(f.record);
    await (process.env.CHAPTER_BENCH ? run : finish(f.runner, run));
    if (process.env.CHAPTER_BENCH)
      console.log({
        wallMs: performance.now() - start,
        routes,
        status: f.saved().status,
      });
    expect(f.saved().status).toBe("done");
    expect(f.saved().checkpoint).toMatchObject({ completed: 2, skipped: 1 });
    expect(f.submit).toHaveBeenCalledTimes(2);
    expect(routes).toEqual([
      chapter,
      chapter + "/exercise/1",
      chapter + "/exercise/3",
      chapter,
    ]);
    f.d.window.close();
  }, 120000);
  it("continues 15 chapters with 14 official Next actions and leaves every report", async () => {
    vi.useFakeTimers();
    const f = fixture(15);
    await finish(f.runner, f.runner.run(f.record));
    expect(f.submit).toHaveBeenCalledTimes(15);
    expect(f.next).toHaveBeenCalledTimes(14);
    expect(f.saved().checkpoint).toMatchObject({
      phase: "done",
      completed: 15,
    });
    expect(f.saved().checkpoint.reports).toHaveLength(15);
    expect(f.saved().checkpoint.message).toContain(
      "not a claim of full course completion",
    );
    f.d.window.close();
  });
  it("skips completed materials without AI or resubmission", async () => {
    vi.useFakeTimers();
    const f = fixture(3, { completed: true });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.solve).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.saved().checkpoint.skipped).toBe(3);
    f.d.window.close();
  });
  it("pauses at official locks", async () => {
    vi.useFakeTimers();
    const f = fixture(3, { locked: true });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.saved().status).toBe("paused");
    expect(f.next).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    f.d.window.close();
  });
  it("submits the selected choice after Study finishes re-rendering it", async () => {
    vi.useFakeTimers();
    const f = fixture(1, { slowSave: true });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.saved().checkpoint.message).toContain("finished");
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("submits once when Study shows only the saved choice after the redraw", async () => {
    vi.useFakeTimers();
    const f = fixture(1, { slowSave: true, collapse: true });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.solve).toHaveBeenCalledOnce();
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.saved().checkpoint.completed).toBe(1);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it.each([false, true])(
    "submits this run's saved, collapsed choice once on resume (reconcile %s)",
    async (reconcile) => {
      vi.useFakeTimers();
      const f = fixture(1, { slowSave: true, collapse: true, savedChoice: 1 });
      const c = f.record.checkpoint;
      c.labels = ["Practice"];
      c.phase = "prepared";
      c.materialUrl = "/courses/1/chapters/1/exercise/1";
      c.question = await questionHash(quiz);
      c.answer = answer;
      c.quiz = quiz;
      await finish(f.runner, f.runner.run(f.record, reconcile));
      expect(f.solve).not.toHaveBeenCalled();
      expect(f.submit).toHaveBeenCalledTimes(1);
      expect(f.saved().status).toBe("done");
      f.d.window.close();
    },
  );
  it("never submits a saved choice that differs from this run's answer", async () => {
    vi.useFakeTimers();
    const f = fixture(1, { slowSave: true, collapse: true, savedChoice: 0 });
    const c = f.record.checkpoint;
    c.labels = ["Practice"];
    c.phase = "prepared";
    c.materialUrl = "/courses/1/chapters/1/exercise/1";
    c.answer = answer;
    c.quiz = quiz;
    await finish(f.runner, f.runner.run(f.record, true));
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.message).toContain(
      "問題文を最後まで読み取れない",
    );
    f.d.window.close();
  });
  /** Pause once an answer is chosen but not sent. Study then shows only the
   * saved choice. */
  async function pausedUnsent(phase: "prepared" | "submitting") {
    vi.useFakeTimers();
    const options = {
      slowSave: true,
      collapse: true,
      savedChoice: undefined as number | undefined,
    };
    const f = fixture(1, options);
    const { save } = f.runner;
    let paused = false;
    Object.assign(f.runner, {
      save: async (r: RunRecord) => {
        const stored = await save(r);
        if (
          !paused &&
          r.checkpoint.phase === phase &&
          (phase === "submitting" ||
            r.checkpoint.message.startsWith("Answer prepared"))
        ) {
          paused = true;
          f.runner.pause();
        }
        return stored;
      },
    });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.saved()).toMatchObject({
      status: "paused",
      checkpoint: { phase },
    });
    // Study finishes saving the choice meanwhile.
    await vi.advanceTimersByTimeAsync(20000);
    options.savedChoice = 1;
    return {
      ...f,
      stored: runRecordSchema.parse(JSON.parse(JSON.stringify(f.saved()))),
    };
  }
  it("sends the saved choice on resume after a pause just before the press", async () => {
    const f = await pausedUnsent("submitting");
    expect(f.stored.checkpoint.sent).toBe(false);
    await finish(f.runner, f.runner.run(f.stored, true));
    expect(f.saved().checkpoint.message).not.toContain(
      "自動で進められない形式",
    );
    expect(f.submit).toHaveBeenCalledOnce();
    expect(f.solve).toHaveBeenCalledOnce();
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it.each(["prepared", "submitting"] as const)(
    "leaves an unsent answer to the student once AI answers are off (%s)",
    async (phase) => {
      const f = await pausedUnsent(phase);
      // As resumeDesktopRun does after the student turns the option off.
      f.stored.plan.quizzes = false;
      await finish(f.runner, f.runner.run(f.stored, true));
      expect(f.submit).not.toHaveBeenCalled();
      expect(f.saved().status).toBe("paused");
      expect(f.saved().checkpoint.message).toContain("確認テストに着きました");
      f.d.window.close();
    },
  );
  it("pauses with the reading problem when a question stays unreadable", async () => {
    vi.useFakeTimers();
    const f = fixture(1, { slowSave: true, unreadable: true });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.solve).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.message).toContain(
      "問題文を最後まで読み取れない",
    );
    f.d.window.close();
  });
  it("waits for delayed loading", async () => {
    vi.useFakeTimers();
    const f = fixture(1, { delayed: true });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("reconciles a submission checkpoint with the official result without resubmitting", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.phase = "submitting";
    f.record.checkpoint.labels = ["Practice"];
    f.record.checkpoint.attempts = 9;
    f.setObservation({ kind: "result", passed: true });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.solve).not.toHaveBeenCalled();
    expect(f.saved().checkpoint.attempts).toBe(9);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("requires the official watched marker after a video ends", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.labels = ["Practice"];
    const video = {
      ended: false,
      paused: false,
      currentTime: 0,
      error: null,
      play: vi.fn(async () => {}),
      pause: vi.fn(),
    };
    f.setObservation({
      kind: "video",
      video: video as unknown as HTMLVideoElement,
    });
    const run = f.runner.run(f.record);
    await vi.advanceTimersByTimeAsync(500);
    video.ended = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.saved().checkpoint.completed).toBe(0);
    expect(f.close).not.toHaveBeenCalled();
    f.d.window.document.querySelector("li")!.append("視聴済み");
    await finish(f.runner, run);
    expect(f.saved().checkpoint.completed).toBe(1);
    expect(f.saved().status).toBe("done");
    f.d.window.close();
  });
  it("keeps the finished player open until the next quiz is officially unlocked", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.labels = ["Practice", "Next quiz"];
    f.record.checkpoint.phase = "video-ended";
    f.d.window.document.querySelector("li")!.append("視聴済み");
    f.d.window.document
      .querySelector("ul")!
      .insertAdjacentHTML(
        "beforeend",
        "<li><button disabled>Next quiz</button></li>",
      );
    f.setObservation({
      kind: "video",
      video: { ended: true, pause: vi.fn() } as unknown as HTMLVideoElement,
    });
    const run = f.runner.run(f.record);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.close).not.toHaveBeenCalled();
    f.d.window.document.querySelector<HTMLButtonElement>(
      "button:disabled",
    )!.disabled = false;
    await finish(f.runner, run);
    expect(f.saved().checkpoint.completed).toBe(2);
    expect(f.submit).toHaveBeenCalledOnce();
    f.d.window.close();
  });
  it("does not complete a course when the official Next control disagrees", async () => {
    vi.useFakeTimers();
    const f = fixture(1, { completed: true });
    vi.mocked(f.dom.nextChapterDisabled).mockReturnValue(false);
    await finish(f.runner, f.runner.run(f.record));
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.message).toContain("新しい章が増えている");
    f.d.window.close();
  });
  it("continues answering and advancing while the document is hidden", async () => {
    vi.useFakeTimers();
    const f = fixture(2);
    Object.defineProperty(f.d.window.document, "hidden", { value: true });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.saved().status).toBe("done");
    expect(f.submit).toHaveBeenCalledTimes(2);
    f.d.window.close();
  });
  it("inspects an uncertain submission while hidden without resubmitting", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.record.checkpoint.phase = "submitting";
    f.record.checkpoint.labels = ["Practice"];
    Object.defineProperty(f.d.window.document, "hidden", { value: true });
    await finishReopening(f);
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.saved().checkpoint.phase).toBe("submitting");
    expect(f.saved().status).toBe("paused");
    expect(f.saved().checkpoint.message).toMatch(
      /2回開き直しても.*送り直しません/,
    );
    f.d.window.close();
  });
  it("stops while the page is saving the answer and cancels submission", async () => {
    vi.useFakeTimers();
    const f = fixture(1, { slowSave: true });
    const run = f.runner.run(f.record);
    for (
      let i = 0;
      i < 30 && f.runner.record?.checkpoint.phase !== "prepared";
      i++
    ) {
      await realDelay(1);
      await vi.advanceTimersByTimeAsync(100);
    }
    f.runner.pause("Stopped.", true);
    await finish(f.runner, run);
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.saved().status).toBe("stopped");
    f.d.window.close();
  });
});
describe("companion ownership", () => {
  it.each([true, false])(
    "keeps exactly one extension panel regardless of script ordering (%s)",
    (extensionFirst) => {
      const d = new JSDOM("");
      const mount = (extension: boolean) => {
        const host = claimCompanion(d.window.document, extension);
        if (host) {
          host.attachShadow({ mode: "open" }).innerHTML =
            '<section class="panel" aria-label="Zenrich companion"></section>';
          d.window.document.body.append(host);
        }
      };
      mount(extensionFirst);
      mount(!extensionFirst);
      mount(true);
      expect(
        d.window.document.querySelectorAll("#zenrich-companion"),
      ).toHaveLength(1);
      expect(
        d.window.document.querySelector<HTMLElement>("#zenrich-companion")!
          .dataset.zenrichOwner,
      ).toBe("extension");
      d.window.close();
    },
  );
  it("replaces a recognizable legacy panel", () => {
    const d = new JSDOM('<div id="zenrich-companion"></div>');
    d.window.document
      .querySelector("div")!
      .attachShadow({ mode: "open" }).innerHTML =
      '<section class="panel" aria-label="Zenrich companion"></section>';
    expect(claimCompanion(d.window.document, true)).not.toBeNull();
    d.window.close();
  });
});

it.each(["passed", "advancing"])(
  "credits a quiz once across a pause while saving %s",
  async (phase) => {
    vi.useFakeTimers();
    const f = fixture(2);
    const { save } = f.runner;
    let paused = false;
    vi.spyOn(f.runner, "save").mockImplementation(async (record) => {
      if (!paused && record.checkpoint.phase === phase) {
        paused = true;
        setTimeout(() => f.runner.pause(), 1000);
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      return save(record);
    });
    await finish(f.runner, f.runner.run(f.record));
    expect(f.saved()).toMatchObject({
      status: "paused",
      checkpoint: { phase },
    });
    await finish(f.runner, f.runner.run(f.saved(), true));
    expect(f.submit).toHaveBeenCalledTimes(2);
    expect(f.saved()).toMatchObject({
      status: "done",
      checkpoint: { completed: 2, skipped: 0 },
    });
    f.d.window.close();
  },
);
