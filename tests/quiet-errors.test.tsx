// @vitest-environment jsdom
// Errors stay small (owner, 2026-12-28): a long one is cut to two lines with
// the rest on request, and old quiz failures are one closed line.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { defaultSettings } from "../src/core/schema";
import { newRun } from "../src/study/model";
import { Message } from "../src/ui/shared";
import { StudyPanel } from "../src/ui/StudyPanel";

const study = vi.hoisted(() => ({ value: {} as any }));
vi.mock("../src/study/desktop", async (original) => ({
  ...(await original<object>()),
  useDesktopStudy: () => study.value,
}));
vi.mock("../src/ui/context", () => ({
  useApp: () => ({ settings: defaultSettings, notes: [], go() {}, run() {} }),
}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const render = (el: React.ReactNode) => act(async () => root.render(el));

it("cuts a long error and opens it on request", async () => {
  await render(<Message role="alert" text="Too short to cut." />);
  expect(host.querySelector("button")).toBeNull();
  const long = "The lecture could not be read. ".repeat(20).trim();
  await render(<Message role="alert" text={long} />);
  const words = host.querySelector("[role=alert]")!;
  expect(words.textContent).toBe(long);
  expect(words.className).toBe("message-cut");
  const more = host.querySelector("button")!;
  expect(more.textContent).toBe("More");
  await act(async () => more.click());
  expect(words.className).toBe("");
  expect(more.textContent).toBe("Less");
});

it("keeps quizzes that were not passed to one closed line below the controls", async () => {
  const run = newRun({
    course: "/courses/1",
    chapters: [{ path: "/courses/1/chapters/2", title: "第14回" }],
    originChapter: "/courses/1/chapters/2",
    start: 0,
    scope: "course",
    quizzes: true,
  });
  run.status = "running";
  run.checkpoint.notices = [3, 4].map((n) => ({
    title: "【確認テスト】",
    basis: "guess" as const,
    detail: "AI could not answer. ".repeat(30),
    url: `/courses/1/chapters/2/exercise/${n}`,
    failed: true,
  }));
  study.value = { active: true, label: "t", record: run, quizzes: true };
  await render(<StudyPanel view={{ label: "t", address: "" } as any} />);
  const list = [...host.querySelectorAll("details")].find((d) =>
    d.querySelector("summary")?.textContent?.startsWith("Quizzes not passed"),
  )!;
  expect(list.open).toBe(false);
  expect(list.querySelector("summary")?.textContent).toBe(
    "Quizzes not passed (2)",
  );
  expect(list.querySelector("strong")?.textContent).toBe(
    "第14回 · 【確認テスト】",
  );
  expect(list.querySelectorAll(".message-cut")).toHaveLength(2);
  const pause = [...host.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Pause",
  )!;
  expect(
    pause.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
