import "fake-indexeddb/auto";
import { JSDOM } from "jsdom";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createTabRunner } from "../companion/tab-runner";
import { pageRecord } from "../src/study/checkpoint";
import { newRun, type RunRecord } from "../src/study/model";
import type { Quiz, Solution } from "../src/ai/study";

// The desktop app evaluates the runner in an isolated world and forwards
// JSON (browser/study.rs). This fake forwards the same JSON in-process.
const native = vi.hoisted(() => ({
  handle: (_command: string, _args?: any): Promise<unknown> => {
    throw new Error("no native fake");
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: any) => native.handle(command, args),
}));

const LABEL = "university-tab-7";
function page(
  items: { label: string; done?: boolean }[],
  url = "https://www.nnn.ed.nico/courses/1/chapters/2",
) {
  const d = new JSDOM("", {
    url,
    pretendToBeVisual: true,
  });
  Object.defineProperty(d.window.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
  });
  d.window.Element.prototype.getClientRects = () =>
    [{ width: 20, height: 20 }] as unknown as DOMRectList;
  d.window.document.body.innerHTML = `<a href="/courses/1">Synthetic course</a><a href="/courses/1/chapters/2">Two</a><a href="/courses/1/chapters/3">Three</a><ul aria-label="必修教材リスト">${items
    .map(
      (i) => `<li><button>${i.label}</button>${i.done ? "視聴済み" : ""}</li>`,
    )
    .join("")}</ul>`;
  return d;
}
const unwrap = (raw: string) => {
  const value = JSON.parse(raw);
  if ("error" in value) throw value.error;
  return value.ok;
};
function fakeNative(doc: Document) {
  const tab = {
    doc,
    world: undefined as ReturnType<typeof createTabRunner> | undefined,
    lost: false,
    closed: false,
    sent: [] as any[],
  };
  native.handle = async (command, args) => {
    const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));
    switch (command) {
      case "study_attach":
        if (tab.closed) throw "Browser is closed.";
        if (tab.lost) {
          tab.world = undefined;
          tab.lost = false;
        }
        tab.world ??= createTabRunner(tab.doc);
        return unwrap(await tab.world.call({ type: "hello" }));
      case "study_send":
        tab.sent.push(json(args.message));
        if (!tab.world || tab.lost || tab.closed)
          throw "The Study page changed. Your saved position is kept.";
        return unwrap(await tab.world.call(json(args.message)));
      case "study_take":
        if (tab.closed) return { closed: true };
        if (!tab.world || tab.lost) return { lost: true };
        return json(await tab.world.next());
      case "study_detach":
        tab.world = undefined;
        return null;
      case "browser_views":
        return {
          tabs: tab.closed
            ? []
            : [
                {
                  label: LABEL,
                  kind: "tab",
                  address: "",
                  title: "",
                  loading: false,
                  status: "",
                },
              ],
          active: LABEL,
        };
    }
    throw `unexpected ${command}`;
  };
  return tab;
}
async function until<T>(read: () => Promise<T | undefined> | T | undefined) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("condition not reached");
}

describe("tab runner protocol", () => {
  it("reads the chapter and rejects unknown or invalid requests", async () => {
    const runner = createTabRunner(
      page([{ label: "Video", done: true }, { label: "Quiz" }]).window.document,
    );
    expect(unwrap(await runner.call({ type: "inspect" }))).toMatchObject({
      course: "/courses/1",
      chapter: "/courses/1/chapters/2",
      courseTitle: "Synthetic course",
      materialOpen: false,
      items: [
        { label: "Video", index: 0, complete: true },
        { label: "Quiz", index: 1, complete: false },
      ],
    });
    expect(JSON.parse(await runner.call({ type: "eval" }))).toEqual({
      error: "Unknown runner request.",
    });
    expect(
      JSON.parse(await runner.call({ type: "start", record: { id: "x" } })),
    ).toHaveProperty("error");
    expect(
      unwrap(await runner.call({ type: "reply", id: "unknown", data: 1 })),
    ).toEqual({ stale: true });
  });

  it("turns checkpoints into correlated requests and keeps only the latest progress", async () => {
    const doc = page([{ label: "Video" }]).window.document;
    const runner = createTabRunner(doc);
    const record: RunRecord = newRun({
      course: "/courses/1",
      originChapter: "/courses/1/chapters/2",
      chapters: [{ path: "/courses/1/chapters/2", title: "Two" }],
      start: 0,
      scope: "chapter",
      quizzes: false,
    });
    // Saved past the last material: the run only confirms it is finished.
    record.checkpoint.labels = ["Video"];
    record.checkpoint.index = 1;
    unwrap(await runner.call({ type: "start", record }));
    const saves: RunRecord[] = [];
    let progress: any;
    await until(async () => {
      const { events } = runner.take();
      expect(events.filter((e) => e.type === "progress").length).toBeLessThan(
        2,
      );
      for (const event of events) {
        if (event.type === "progress") progress = event;
        if (event.type === "save") {
          saves.push(event.record);
          unwrap(
            await runner.call({
              type: "reply",
              id: event.id,
              data: event.record,
            }),
          );
        }
      }
      return !runner.runner.running && progress?.record.status === "done";
    });
    expect(saves.at(-1)?.status).toBe("done");
    expect(new Set(saves.map((s) => s.id))).toEqual(new Set([record.id]));
  });
});

describe("desktop Study controller", () => {
  let study: typeof import("../src/study/desktop");
  let core: typeof import("../src/core/db");
  beforeEach(async () => {
    vi.resetModules();
    core = await import("../src/core/db");
    await core.db.studyRuns.clear();
    study = await import("../src/study/desktop");
  });
  afterEach(async () => {
    await study.resetDesktopStudy();
    vi.unstubAllGlobals();
  });

  const quiz: Quiz = {
    title: "Practice",
    statement: "What is 2 + 2?",
    questions: [
      { id: "q1", text: "Choose one.", kind: "single", options: ["3", "4"] },
    ],
  };
  const answer: Solution = {
    certain: true,
    explanation: "The lecture says 2 + 2 = 4.",
    answers: [{ id: "q1", choices: [2], text: "" }],
  };
  /**
   * A quiz request from the page runner, answered by the desktop controller:
   * the private collector (faked here) saves the lecture text on the run and
   * local AI (the helper, faked here) answers from it.
   */
  async function quizRun(
    notes: string,
    setup = true,
    options: {
      quiz?: Quiz;
      reply?: (params: any) => string;
      pictures?: { at: string; url: string }[];
      vision?: boolean;
    } = {},
  ) {
    const asked = options.quiz ?? quiz;
    const reply = options.reply ?? (() => JSON.stringify(answer));
    const params: any[] = [];
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const { localProvider } = await import("../src/ai/local-provider");
    const { contextFingerprint } = await import("../src/study/context");
    await core.updateSettings({ provider: { ...localProvider } });
    const tab = fakeNative(
      page([{ label: "Video", done: true }, { label: "Quiz" }]).window.document,
    );
    const tasks: any[] = [],
      prompts: string[] = [];
    const page_ = native.handle;
    native.handle = async (command, args) => {
      if (command === "desktop_collection_start") {
        tasks.push(args.task);
        const r = (await core.db.studyRuns.get(args.task.run))!;
        const prompt = JSON.stringify({ quiz: args.task.quiz, notes });
        r.checkpoint.context = {
          status: "ready",
          sources: [{ id: "lecture", title: "Lecture", url: "" }],
          fingerprint: await contextFingerprint(prompt),
          prompt,
          ...(args.task.pictures
            ? {
                pictures: args.task.pictures.map(({ at }: { at: string }) => ({
                  at,
                  type: "image/png",
                  data: "QUJD",
                })),
              }
            : {}),
        };
        await core.db.studyRuns.put(r);
        return null;
      }
      if (command === "desktop_collection_status")
        return { running: false, progress: "" };
      if (command === "desktop_local_ai") {
        if (args.method === "ai-info")
          return {
            state: setup ? "ready" : "missing",
            vision: !!options.vision,
          };
        if (args.method === "ai-generate") {
          prompts.push(args.params.prompt);
          params.push(args.params);
        }
        return { state: "done", result: reply(args.params) };
      }
      return page_(command, args);
    };
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    const record = await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.checkpoint.phase === "opening" ? r : undefined;
    });
    // The runner asks exactly as it does in front of an official quiz.
    const solved = tab
      .world!.runner.solve(
        asked,
        record,
        new AbortController().signal,
        options.pictures ?? [],
      )
      .then(
        (value) => ({ value }),
        (error: Error) => ({ error: error.message }),
      );
    return { record, tasks, prompts, params, solved: await solved };
  }

  it("answers the runner's quiz from the collected lecture with local AI", async () => {
    const notes = "[S1] Lecture\n\nThe lecturer says 2 + 2 = 4.";
    const { record, tasks, prompts, solved } = await quizRun(notes);
    expect(solved).toEqual({ value: answer });
    expect(tasks).toEqual([{ kind: "quizContext", run: record.id, quiz }]);
    expect(prompts).toEqual([JSON.stringify({ quiz, notes })]);
    const saved = (await core.db.studyRuns.get(record.id))!;
    expect(saved.checkpoint.attempts).toBe(1);
    expect(saved.checkpoint.context?.status).toBe("ready");
    await study.haltDesktopRun(false);
  });

  const pictures = [
    { at: "q1 choice 1", url: "https://cdn.nnn.ed.nico/1.svg?Signature=s" },
  ];
  it("reads no pictures for local AI that cannot see", async () => {
    const { tasks, params, solved } = await quizRun("Lecture", true, {
      pictures,
    });
    expect(tasks[0].pictures).toBeUndefined();
    expect(params[0].pictures).toBeUndefined();
    expect(solved).toEqual({ value: answer });
    await study.haltDesktopRun(false);
  });

  it("shows local AI a quiz's pictures and doubts what it saw", async () => {
    const { record, tasks, params, solved } = await quizRun("Lecture", true, {
      pictures,
      vision: true,
    });
    expect(tasks[0].pictures).toEqual(pictures);
    expect(params[0].pictures).toEqual([
      { at: "q1 choice 1", type: "image/png", data: "QUJD" },
    ]);
    expect(params[0].system).toContain("Look at each of them");
    expect(solved).toEqual({
      value: { ...answer, certain: false, basis: "unsure" },
    });
    // The page never gets the pictures back, and no signed address is saved.
    const saved = (await core.db.studyRuns.get(record.id))!;
    expect(saved.checkpoint.context?.pictures).toHaveLength(1);
    expect(JSON.stringify(saved)).not.toContain("Signature");
    expect(pageRecord(saved).checkpoint.context?.pictures).toBeUndefined();
    await study.haltDesktopRun(false);
  });

  it("picks a fallback choice instead of stopping when local AI is not set up", async () => {
    const { tasks, prompts, solved } = await quizRun("Lecture", false);
    // Nothing is collected or sent, and the run still gets a valid choice.
    expect(tasks).toEqual([]);
    expect(prompts).toEqual([]);
    const value = (solved as { value: Solution }).value;
    expect(value.basis).toBe("guess");
    expect(value.explanation).toMatch(
      /Fallback pick.*AIがまだ準備できていません/,
    );
    expect(value.answers[0].choices).toHaveLength(1);
    await study.haltDesktopRun(false);
  });

  it("still stops for a written answer it cannot get from AI", async () => {
    const word: Quiz = {
      ...quiz,
      questions: [{ id: "q1", text: "Write it.", kind: "word", options: [] }],
    };
    const { solved } = await quizRun("Lecture", false, { quiz: word });
    expect(solved).toEqual({
      error: expect.stringMatching(/AIがまだ準備できていません/),
    });
    await study.haltDesktopRun(false);
  });

  it("repairs the measured local-model slip of copying the option into text", async () => {
    // Observed with the bundled model on a real quiz (redacted): the right
    // choice number plus the option label in `text`, which used to pause
    // the run with "AI returned an invalid choice".
    const { solved, params } = await quizRun(
      "[S1] Lecture\n\n2 + 2 = 4.",
      true,
      {
        reply: () =>
          JSON.stringify({
            ...answer,
            answers: [{ id: "q1", choices: [2], text: "4" }],
          }),
      },
    );
    expect(solved).toEqual({ value: answer });
    // One unconstrained request was enough.
    expect(params).toHaveLength(1);
    expect(params[0].schema).toBeUndefined();
    await study.haltDesktopRun(false);
  });

  it("retries once with a JSON schema, then picks from the lecture text", async () => {
    const notes = "[S1] Lecture\n\nThe lecturer says the answer is 4.";
    const { solved, params } = await quizRun(notes, true, {
      reply: () => "I think it is probably the second one.",
    });
    expect(params).toHaveLength(2);
    expect(
      params[1].schema.properties.answers.prefixItems[0].properties.choices
        .items.enum,
    ).toEqual([1, 2]);
    const value = (solved as { value: Solution }).value;
    expect(value.basis).toBe("guess");
    expect(value.answers).toEqual([{ id: "q1", choices: [2], text: "" }]);
    expect(value.explanation).toContain("matching the lecture text");
    await study.haltDesktopRun(false);
  });

  it("keeps the usable answer and picks the rest when the retry itself fails", async () => {
    const two: Quiz = {
      ...quiz,
      questions: [
        quiz.questions[0],
        { id: "q2", text: "Unit", kind: "single", options: ["m", "kg"] },
      ],
    };
    const { solved, params } = await quizRun(
      "[S1] Lecture\n\nThe lecturer says the answer is 4.",
      true,
      {
        quiz: two,
        reply: (request) => {
          // The desktop bridge rejects with plain text, not an Error.
          if (request.schema) throw "Local inference failed.";
          return JSON.stringify({
            ...answer,
            answers: [
              { id: "q1", choices: [9], text: "" },
              { id: "q2", choices: [1], text: "" },
            ],
          });
        },
      },
    );
    expect(params).toHaveLength(2);
    const value = (solved as { value: Solution }).value;
    expect(value.basis).toBe("guess");
    expect(value.answers).toEqual([
      { id: "q1", choices: [2], text: "" },
      { id: "q2", choices: [1], text: "" },
    ]);
    expect(value.explanation).toContain("Local inference failed.");
    await study.haltDesktopRun(false);
  });

  // One radio question the reply misses, and one written answer it gives.
  const mixed: Quiz = {
    ...quiz,
    questions: [
      quiz.questions[0],
      { id: "q2", text: "Write the sum.", kind: "word", options: [] },
    ],
  };
  const mixedReply = (certain: boolean) => () =>
    JSON.stringify({
      certain,
      explanation: "x",
      answers: [
        { id: "q1", choices: [], text: "" },
        { id: "q2", choices: [], text: "four" },
      ],
    });

  it("keeps a written AI answer and picks only the missing choice", async () => {
    const { solved } = await quizRun("[S1] Lecture\n\nThe answer is 4.", true, {
      quiz: mixed,
      reply: mixedReply(true),
    });
    expect(solved).toMatchObject({
      value: {
        basis: "guess",
        answers: [
          { id: "q1", choices: [2], text: "" },
          { id: "q2", choices: [], text: "four" },
        ],
      },
    });
    await study.haltDesktopRun(false);
  });

  it("goes on when the AI is unsure of a quiz with a written answer", async () => {
    const { solved } = await quizRun("[S1] Lecture\n\nThe answer is 4.", true, {
      quiz: mixed,
      reply: mixedReply(false),
    });
    expect(solved).toMatchObject({
      value: {
        certain: false,
        basis: "guess",
        answers: [
          { id: "q1", choices: [2], text: "" },
          { id: "q2", choices: [], text: "four" },
        ],
      },
    });
    await study.haltDesktopRun(false);
  });

  it("keeps first-reply answers when the second request fails", async () => {
    const two: Quiz = {
      ...quiz,
      questions: [
        quiz.questions[0],
        { ...quiz.questions[0], id: "q2", text: "Which is odd?" },
      ],
    };
    const { solved, params } = await quizRun(
      "[S1] Lecture\n\nThe answer is 4.",
      true,
      {
        quiz: two,
        reply: (p) => {
          if (p.schema) throw new Error("Incomplete local answer.");
          return JSON.stringify({
            certain: true,
            explanation: "x",
            answers: [
              { id: "q1", choices: [], text: "" },
              { id: "q2", choices: [1], text: "" },
            ],
          });
        },
      },
    );
    expect(params).toHaveLength(2);
    expect(solved).toMatchObject({
      value: {
        basis: "guess",
        answers: [
          { id: "q1", choices: [2] },
          { id: "q2", choices: [1] },
        ],
      },
    });
    await study.haltDesktopRun(false);
  });

  it("answers a single-choice quiz from related excerpts when the lecture exceeds the budget", async () => {
    const filler = "これは関係のない話です。".repeat(1200);
    const notes = `[S1] Lecture\n\n${filler}\nThe lecturer says 2 + 2 = 4.\n${filler}`;
    const { record, prompts, solved } = await quizRun(notes);
    expect(prompts).toHaveLength(1);
    expect(prompts[0].length).toBeLessThanOrEqual(12000);
    expect(prompts[0]).toContain("2 + 2 = 4");
    const value = (solved as { value: Solution }).value;
    expect(value.basis).toBe("excerpts");
    expect(value.answers).toEqual(answer.answers);
    const saved = (await core.db.studyRuns.get(record.id))!;
    expect(saved.checkpoint.attempts).toBe(1);
    await study.haltDesktopRun(false);
  });

  it("answers a written question from related excerpts when the lecture exceeds the budget", async () => {
    const word: Quiz = {
      ...quiz,
      questions: [{ id: "q1", text: "Write it.", kind: "word", options: [] }],
    };
    const written = [{ id: "q1", choices: [], text: "4" }];
    const { prompts, solved } = await quizRun("x".repeat(13000), true, {
      quiz: word,
      reply: () => JSON.stringify({ ...answer, answers: written }),
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0].length).toBeLessThanOrEqual(12000);
    expect(solved).toMatchObject({
      value: { basis: "excerpts", answers: written },
    });
    await study.haltDesktopRun(false);
  });

  it("starts auto-study in one click from the first unfinished material, or resumes", async () => {
    fakeNative(
      page([{ label: "Intro", done: true }, { label: "Video" }]).window
        .document,
    );
    const { autoStudy } = await import("../src/ui/StudyPanel");
    await autoStudy(LABEL);
    const [record] = await core.db.studyRuns.toArray();
    expect(record.plan).toMatchObject({ scope: "course", start: 1 });
    await study.haltDesktopRun(false);
    await until(() => !study.desktopStudyState().active);
    // The same click on the same course continues the saved run.
    await autoStudy(LABEL);
    expect(await core.db.studyRuns.count()).toBe(1);
    expect(study.desktopStudyState().record?.id).toBe(record.id);
    await study.haltDesktopRun(false);
  });

  it("runs a chapter in the tab and saves progress under a desktop session", async () => {
    const tab = fakeNative(
      page([
        { label: "Intro", done: true },
        { label: "Video", done: true },
      ]).window.document,
    );
    await study.selectTab(LABEL);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    const record = await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.status === "done" ? r : undefined;
    });
    expect(record.session).toMatch(/^desktop-/);
    expect(record.tabId).toBe(7);
    // Quizzes are answered with AI unless the student turned it off.
    expect(record.plan.quizzes).toBe(true);
    expect(record.checkpoint.skipped).toBe(2);
    await until(() => !study.desktopStudyState().active);
    // Only data crossed into the page: requests the runner understands.
    expect(new Set(tab.sent.map((m) => m.type))).toEqual(
      new Set(["inspect", "prepare", "start", "reply"]),
    );
  });

  it("keeps an answered test for the export, and runs on when it cannot", async () => {
    const tab = fakeNative(page([{ label: "Quiz" }]).window.document);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.checkpoint.phase === "opening";
    });
    const { runner } = tab.world!;
    // Only the positions below are saved from here on, not the page's own.
    vi.spyOn(runner, "persist").mockReturnValue(new Promise(() => {}));
    const url = "/courses/1/chapters/2/exercise/3";
    const sending = structuredClone(runner.record!);
    Object.assign(sending.checkpoint, {
      phase: "submitting",
      sent: true,
      materialUrl: url,
      quiz: {
        title: "Test",
        statement: "2 + 2?",
        questions: [
          { id: "q1", text: "", kind: "single", options: ["3", "4"] },
        ],
      },
      answer: {
        certain: true,
        explanation: "2 + 2 = 4",
        answers: [{ id: "q1", choices: [2], text: "" }],
      },
    });
    const put = vi
      .spyOn(core.db.quizLogs, "put")
      .mockRejectedValueOnce(new Error("Quota exceeded."));
    await runner.save(sending);
    expect(put).toHaveBeenCalledOnce();
    expect(await core.db.quizLogs.count()).toBe(0);
    const [saved] = await core.db.studyRuns.toArray();
    expect([saved.status, saved.checkpoint.phase]).toEqual([
      "running",
      "submitting",
    ]);
    const passed = structuredClone(sending);
    passed.checkpoint.phase = "passed";
    await runner.save(passed);
    expect(await core.db.quizLogs.get(url)).toMatchObject({
      tries: [{ passed: true, answer: { answers: [{ choices: [2] }] } }],
    });
    await study.haltDesktopRun(false);
  });

  it("shows what the player is doing instead of the text saved before it played", async () => {
    const tab = fakeNative(page([{ label: "Video" }]).window.document);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.checkpoint.phase === "opening";
    });
    const { runner } = tab.world!;
    const playing = structuredClone(runner.record!);
    playing.checkpoint.phase = "playing";
    playing.checkpoint.message = "Starting the video…";
    await runner.save(playing);
    const shown = () => study.desktopStudyState().record?.checkpoint.message;
    await until(() => shown() === "Starting the video…");
    playing.checkpoint.message = "Playing the video at normal speed · 0:05";
    runner.update(playing, true);
    await until(() => shown() === playing.checkpoint.message);
    // A late report must not cover why the run was paused.
    await study.haltDesktopRun(false);
    runner.update(playing, true);
    await new Promise((r) => setTimeout(r, 1000));
    expect(shown()).toContain("一時停止しました");
  });

  it("attaches again after a planned navigation and resumes at its target", async () => {
    const tab = fakeNative(page([{ label: "Video" }]).window.document);
    // A course run first reads the chapter list on the course page.
    await study.startDesktopRun(LABEL, { scope: "course", start: 0 });
    await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.checkpoint.phase === "discovering" &&
        r.checkpoint.target === "/courses/1"
        ? r
        : undefined;
    });
    await until(() => !study.desktopStudyState().running);
    expect(study.desktopStudyState().active).toBe(true);
    // The page navigated: the old world's globals are gone.
    tab.doc = page([], "https://www.nnn.ed.nico/courses/1").window.document;
    tab.lost = true;
    const record = await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.plan.chapters.length ? r : undefined;
    });
    expect(record.plan.chapters.map((c) => c.path)).toEqual([
      "/courses/1/chapters/2",
      "/courses/1/chapters/3",
    ]);
    expect(record.checkpoint).toMatchObject({
      phase: "navigating",
      target: "/courses/1/chapters/2",
    });
    expect(record.status).toBe("running");
    expect(tab.sent.filter((m) => m.type === "start")).toHaveLength(2);
    await study.haltDesktopRun(false);
  });

  /** A course run whose planned course page has not come yet. */
  async function planned() {
    const tab = fakeNative(page([{ label: "Video" }]).window.document);
    const actions: string[] = [];
    const site = { address: "", attach: true };
    const handle = native.handle;
    native.handle = async (command, args) => {
      if (command === "browser_action") {
        actions.push(args.action);
        return null;
      }
      if (command === "study_attach" && !site.attach)
        throw "Open a ZEN Study page first.";
      const result = (await handle(command, args)) as any;
      if (command === "browser_views" && result.tabs[0])
        result.tabs[0].address = site.address;
      return result;
    };
    await study.startDesktopRun(LABEL, { scope: "course", start: 0 });
    await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.checkpoint.phase === "discovering" && r.checkpoint.target;
    });
    await until(() => !study.desktopStudyState().running);
    let ahead = 0;
    const now = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => now() + ahead);
    const starts = () => tab.sent.filter((m) => m.type === "start").length;
    return {
      tab,
      site,
      actions,
      starts,
      later: () => (ahead += 61000),
      shown: () => study.desktopStudyState().record?.checkpoint.message ?? "",
    };
  }

  it("opens a planned page again when the engine kept the old one", async () => {
    // Without a connection a navigation fails and the old page just stays.
    const p = await planned();
    await new Promise((r) => setTimeout(r, 1000));
    expect(p.starts()).toBe(1);
    p.later();
    await until(() => p.starts() === 2);
    expect(study.desktopStudyState().active).toBe(true);
    vi.restoreAllMocks();
    await study.haltDesktopRun(false);
  });

  it("reloads a page that does not come and goes on once it does", async () => {
    const p = await planned();
    p.site.attach = false;
    p.tab.lost = true;
    await new Promise((r) => setTimeout(r, 1000));
    expect(p.actions).toEqual([]);
    p.later();
    await until(() => p.actions.length === 1);
    expect(p.actions).toEqual(["reload"]);
    expect(p.shown()).toContain("1分ごとに開き直しています");
    expect(study.desktopStudyState().active).toBe(true);
    p.tab.doc = page([], "https://www.nnn.ed.nico/courses/1").window.document;
    p.site.attach = true;
    await until(() => p.starts() === 2);
    vi.restoreAllMocks();
    await study.haltDesktopRun(false);
  });

  it("waits for a sign-in without reloading its page", async () => {
    const p = await planned();
    p.site.attach = false;
    p.site.address = "https://auth.zenid.jp";
    p.tab.lost = true;
    await new Promise((r) => setTimeout(r, 1000));
    p.later();
    await until(() => p.shown().includes("ログインを待っています"));
    expect(p.actions).toEqual([]);
    expect(study.desktopStudyState().active).toBe(true);
    vi.restoreAllMocks();
    await study.haltDesktopRun(false);
  });

  it("pauses when the page reloads outside a planned navigation", async () => {
    const tab = fakeNative(page([{ label: "Video" }]).window.document);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    // The runner opens the material and waits for Study to show it.
    await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.checkpoint.phase === "opening";
    });
    tab.lost = true;
    const record = await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.status === "paused" ? r : undefined;
    });
    expect(record.checkpoint.message).toMatch(/再読み込みされたか切り替わった/);
    expect(study.desktopStudyState().active).toBe(false);
  });

  it("resumes right after a pause without a second runner or loop", async () => {
    const tab = fakeNative(page([{ label: "Video" }]).window.document);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.checkpoint.phase === "opening";
    });
    await study.haltDesktopRun(false);
    const [paused] = await core.db.studyRuns.toArray();
    await study.resumeDesktopRun(LABEL, paused.id);
    const resumed = await until(async () => {
      const r = await core.db.studyRuns.get(paused.id);
      return r?.status === "running" &&
        tab.sent.filter((m) => m.type === "start").length === 2 &&
        r.checkpoint.phase === "opening"
        ? r
        : undefined;
    });
    expect(resumed.checkpoint.completed).toBe(0);
    expect(tab.world?.runner.running).toBe(true);
    expect(tab.sent.filter((m) => m.type === "start")).toHaveLength(2);
    await study.haltDesktopRun(true);
    await until(async () =>
      (await core.db.studyRuns.get(paused.id))?.status === "stopped"
        ? true
        : undefined,
    );
  });

  it("pauses when the tab is closed and can stop the saved run", async () => {
    const tab = fakeNative(page([{ label: "Video" }]).window.document);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    tab.closed = true;
    const record = await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.status === "paused" ? r : undefined;
    });
    expect(record.checkpoint.message).toMatch(/タブが閉じられた/);
    await study.stopSavedRun(record.id);
    expect((await core.db.studyRuns.get(record.id))?.status).toBe("stopped");
  });

  it("refuses a page that already ran ahead of a paused run", async () => {
    fakeNative(page([{ label: "Video" }]).window.document);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    await study.haltDesktopRun(false);
    const [paused] = await core.db.studyRuns.toArray();
    expect(paused.status).toBe("paused");
    // A late save from the page cannot set the run running again.
    const late = structuredClone(paused);
    late.status = "running";
    const { mergeCheckpoint } = await import("../src/study/checkpoint");
    expect(() => mergeCheckpoint(paused, late)).toThrow(/Run paused/);
  });

  it("marks runs left running by an earlier app session as paused", async () => {
    const stale = newRun({
      course: "/courses/1",
      originChapter: "/courses/1/chapters/2",
      chapters: [],
      start: 0,
      scope: "chapter",
      quizzes: false,
    });
    stale.status = "running";
    stale.session = "desktop-earlier";
    const extension = { ...structuredClone(stale), id: crypto.randomUUID() };
    extension.session = "extension-session";
    await core.db.studyRuns.bulkPut([stale, extension]);
    await study.recoverDesktopRuns();
    expect((await core.db.studyRuns.get(stale.id))?.status).toBe("paused");
    // Runs owned by the Edge extension are left to the extension.
    expect((await core.db.studyRuns.get(extension.id))?.status).toBe("running");
  });
});
