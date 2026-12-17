import { it, expect } from "vitest";
import { newRun } from "../src/study/model";
import { chooseRun, runState, runNext } from "../src/study/presentation";
it("keeps the selected position ahead of a newer diagnostic run", () => {
  const plan = {
    course: "/courses/1",
    chapters: Array.from({ length: 15 }, (_, i) => ({
      path: `/courses/1/chapters/${i + 1}`,
      title: `Chapter ${i + 1}`,
    })),
    originChapter: "/courses/1/chapters/1",
    start: 0,
    scope: "course" as const,
    quizzes: true,
  };
  const actual = newRun(plan),
    diagnostic = newRun(plan);
  actual.checkpoint.chapter = plan.chapters[4].path;
  actual.checkpoint.completed = 7;
  diagnostic.updatedAt += 10000;
  expect(chooseRun([diagnostic, actual])?.id).toBe(actual.id);
  expect(chooseRun([diagnostic, actual], diagnostic.id)?.id).toBe(
    diagnostic.id,
  );
  expect(runState(actual)).toBe("Paused");
  actual.status = "done";
  expect(runState(actual)).toBe("Videos & quizzes processed");
  expect(runNext(actual)).toContain("university determines course completion");
});

it("distinguishes preparing lecture materials from generating an answer", () => {
  const record = newRun({
    course: "/courses/1",
    originChapter: "/courses/1/chapters/1",
    chapters: [],
    scope: "course",
    start: 0,
    quizzes: true,
  });
  record.status = "running";
  record.checkpoint.phase = "solving";
  record.checkpoint.context = {
    status: "preparing",
    sources: [],
    fingerprint: "",
    prompt: "",
  };
  expect(runState(record)).toBe("Preparing lecture materials");
  record.checkpoint.context.status = "ready";
  expect(runState(record)).toBe("Preparing an answer");
  record.status = "paused";
  record.checkpoint.context.status = "preparing";
  expect(runState(record)).toBe("Paused");
});
