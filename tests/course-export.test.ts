import "fake-indexeddb/auto";
import { beforeEach, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { db, newNote } from "../src/core/db";
import {
  layOut,
  readCourses,
  safeName,
  zipCourses,
} from "../src/core/course-export";
import { logQuiz, type QuizLog } from "../src/study/quiz-log";
import { newRun, type RunRecord } from "../src/study/model";
import { createWorkspaceArchive, importWorkspace } from "../src/core/portable";
import type { ArchiveItem } from "../src/archive/model";

const PATH = "/courses/1/chapters/2/exercise/3";
const quiz = {
  title: "確認テスト：序章",
  statement: "正しいものを選べ。",
  questions: [
    {
      id: "q1",
      text: "同意は？",
      kind: "single" as const,
      options: ["① 一度きり", "② 撤回できる"],
    },
  ],
};
const answer = (choice: number) => ({
  certain: true,
  explanation: "講義のとおり。",
  answers: [{ id: "q1", choices: [choice], text: "" }],
});
const at = (over: Partial<RunRecord["checkpoint"]>): RunRecord => {
  const r = newRun({
    course: "/courses/1",
    courseTitle: "倫理",
    chapters: [{ path: "/courses/1/chapters/2", title: "第1章" }],
    originChapter: "/courses/1/chapters/2",
    start: 0,
    scope: "chapter",
    quizzes: true,
  });
  Object.assign(r.checkpoint, { materialUrl: PATH, quiz }, over);
  return r;
};
/** Play saved positions one after another, as the app does. */
const play = (...states: RunRecord[]) =>
  states.reduce<QuizLog | undefined>(
    (log, next, i) =>
      i ? (logQuiz(states[i - 1], next, log) ?? log) : undefined,
    undefined,
  );
const sending = (choice: number, wrong?: string[][]) =>
  at({
    phase: "submitting",
    answer: answer(choice),
    wrong: wrong ? { url: PATH, answers: wrong } : null,
  });

it("keeps a test with every answer sent and Study's results", () => {
  const log = play(
    at({ phase: "prepared", answer: answer(1) }),
    { ...sending(1), checkpoint: { ...sending(1).checkpoint, sent: false } },
    sending(1),
    sending(1),
    at({
      phase: "ready",
      answer: null,
      wrong: { url: PATH, answers: [["一度きり"]] },
    }),
    sending(2, [["一度きり"]]),
    at({
      phase: "passed",
      answer: answer(2),
      wrong: { url: PATH, answers: [["一度きり"]] },
    }),
  );
  expect(log).toMatchObject({
    id: PATH,
    courseId: "1",
    course: "倫理",
    chapter: "第1章",
    quiz,
  });
  expect(
    log!.tries.map((t) => [t.answer.answers[0].choices[0], t.passed]),
  ).toEqual([
    [1, false],
    [2, true],
  ]);
  // An answer that was only prepared, or a pause, records nothing.
  expect(
    play(
      at({ phase: "solving", answer: null }),
      at({ phase: "prepared", answer: answer(1) }),
    ),
  ).toBeUndefined();
  expect(
    play(sending(1), at({ phase: "paused", answer: answer(1) }))?.tries,
  ).toBeUndefined();
});

it("does not log a result for an answer that was never sent", () => {
  const unsent = at({ phase: "submitting", sent: false, answer: answer(1) });
  expect(
    play(unsent, at({ phase: "passed", answer: answer(1) })),
  ).toBeUndefined();
  expect(
    play(
      unsent,
      at({
        phase: "ready",
        answer: null,
        wrong: { url: PATH, answers: [["一度きり"]] },
      }),
    ),
  ).toBeUndefined();
});

const item = (over: Partial<ArchiveItem>): ArchiveItem => ({
  id: "i",
  courseId: "1",
  chapterId: "2",
  materialId: "9",
  chapterTitle: "第1章: 序",
  title: "講義",
  order: 1,
  kind: "audio",
  sourceUrl: "https://www.nnn.ed.nico/courses/1/chapters/2?token=secret",
  selected: true,
  status: "done",
  text: "古い本文",
  files: [],
  ...over,
});
beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.notes.bulkAdd([
    newNote({ id: "n1", title: "講義", course: "倫理", body: "直した本文" }),
    newNote({ id: "n2", title: "メモ/自分", course: "倫理", body: "考え" }),
    newNote({ id: "n3", title: "別", course: "数学", body: "別の科目" }),
  ]);
  await db.courseArchives.add({
    id: "arc",
    courseId: "1",
    title: "倫理",
    sourceUrl: "https://www.nnn.ed.nico/courses/1",
    chapters: [{ id: "2", title: "第1章: 序", order: 0 }],
    items: [
      item({ id: "a", noteId: "n1", files: ["arc-a-v0/audio.wav"] }),
      item({
        id: "b",
        title: "配布資料",
        kind: "document",
        order: 2,
        text: "表の文字",
        files: ["arc-b/original.pdf"],
      }),
      item({
        id: "c",
        title: "未収集",
        kind: "document",
        order: 3,
        status: "error",
        text: "",
        error: "Study refused it.",
      }),
    ],
    createdAt: 1,
    updatedAt: 1,
    keepVideo: true,
  });
  await db.quizLogs.add(
    play(sending(1), { ...at({ phase: "passed", answer: answer(1) }) }) ??
      (Promise.reject(new Error("no log")) as never),
  );
  await db.cards.add({
    id: "k",
    front: "問",
    back: "答",
    course: "倫理",
    due: 0,
    interval: 0,
    reviews: 0,
  });
});

it("lays a course out so that it can be read without Zenrich", async () => {
  const courses = await readCourses();
  expect(courses.map((c) => c.title)).toEqual(["数学", "倫理"]);
  const plan = layOut(courses.filter((c) => c.title === "倫理"));
  const files = unzipSync(await zipCourses(plan, false));
  expect(Object.keys(files)).toEqual([
    "README.txt",
    "倫理/01 第1章 序/01 講義.md",
    "倫理/01 第1章 序/02 配布資料.md",
    "倫理/01 第1章 序/Test 確認テスト：序章.md",
    "倫理/Library pages/メモ 自分.md",
    "倫理/Review cards.md",
    "倫理/Contents.md",
    "倫理/data.json",
  ]);
  const read = (name: string) => strFromU8(files[name]);
  // The student's own corrections win over the collected text.
  expect(read("倫理/01 第1章 序/01 講義.md")).toContain("直した本文");
  expect(read("倫理/Contents.md")).toContain(
    "03 未収集 (material): not saved. Study refused it.",
  );
  const test = read("倫理/01 第1章 序/Test 確認テスト：序章.md");
  expect(test).toContain("1. 一度きり\n2. 撤回できる");
  expect(test).toContain("- Answer (passed): 1. 一度きり");
  expect(JSON.parse(read("倫理/data.json"))).toMatchObject({
    title: "倫理",
    confirmationTests: [{ id: PATH }],
  });
  expect(
    Object.values(files)
      .map((f) => strFromU8(f))
      .join(),
  ).not.toContain("secret");
  expect(plan.held).toEqual(
    [
      ["audio", "arc-a-v0", "audio.wav", "倫理/01 第1章 序/01 講義"],
      ["video", "arc-a-v0", "video.input", "倫理/01 第1章 序/01 講義"],
      ["original", "arc-b", "original.pdf", "倫理/01 第1章 序/02 配布資料"],
    ].map(([kind, folder, file, name]) => ({ kind, folder, file, name })),
  );
});

it("makes names every system accepts", () => {
  expect(safeName('a/b:c*"d"?')).toBe("a b c d");
  expect(safeName("con")).toBe("_con");
  expect(safeName("..")).toBe("Untitled");
  expect(safeName("終わり. ")).toBe("終わり");
  const long = safeName("あ".repeat(100));
  expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(120);
  expect(long).toMatch(/^あ+$/);
});

it("carries tests through a workspace backup", async () => {
  const backup = await createWorkspaceArchive();
  const [log] = await db.quizLogs.toArray();
  await db.delete();
  await db.open();
  const file = new File([backup.buffer as ArrayBuffer], "w.zenrich");
  await importWorkspace(file);
  await importWorkspace(file);
  expect(await db.quizLogs.toArray()).toEqual([log]);
});

it("says so when only the overview of a report was collected", async () => {
  const [archive] = await db.courseArchives.toArray();
  const report = item({
    id: "r",
    title: "レポート",
    kind: "report",
    order: 4,
    status: "pending",
    text: "章の概要",
    outline: "章の概要",
  });
  await db.courseArchives.update(archive.id, {
    items: [...archive.items, report],
  });
  const courses = (await readCourses()).filter((c) => c.title === "倫理");
  const { texts } = layOut(courses);
  const read = (end: string) => texts.find((t) => t.name.endsWith(end))!.text;
  expect(read("Contents.md")).toContain(
    "04 レポート (report): only part saved. The rest has not been collected yet.",
  );
  expect(read("04 レポート.md")).toContain(
    "> Incomplete: only part saved. The rest has not been collected yet.",
  );
  expect(read("Contents.md")).toContain("- 02 配布資料 (material)\n");
});

it("exports a test once when a restored backup repeats its course", async () => {
  const backup = await createWorkspaceArchive();
  await importWorkspace(new File([backup.buffer as ArrayBuffer], "w.zenrich"));
  expect(await db.courseArchives.count()).toBe(2);
  expect(await db.quizLogs.count()).toBe(1);
  const courses = (await readCourses()).filter((c) => c.title === "倫理");
  const tests = layOut(courses).texts.filter((t) => t.name.includes("/Test "));
  expect(tests.map((t) => t.name)).toHaveLength(1);
});
