// @vitest-environment jsdom
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.resetModules());

it("turns Planner off in an existing workspace, closes its tab and still shows its deadlines", async () => {
  const old = new Dexie("zenrich");
  old.version(7).stores({
    notes: "id,updatedAt,course,kind",
    tasks: "id,due,course",
    cards: "id,due,course,deckId",
    decks: "id,name",
    settings: "id",
    vectors: "id,noteId,model",
    media: "id",
    studyRuns: "id,plan.course,updatedAt",
    transcriptionJobs: "audioId,transcriptId",
    courseArchives: "id,courseId,updatedAt",
    archiveJobs: "id,archiveId,courseId,updatedAt",
    quizLogs: "id,courseId",
  });
  const { defaultSettings } = await import("../src/core/schema");
  await old.table("settings").put({
    ...defaultSettings,
    modules: ["planner", "library", "study", "focus"],
  });
  await old.table("tasks").put({
    id: "zenstudy:1",
    title: "Report 1",
    course: "Anthropology",
    due: "2099-01-01",
    done: false,
    createdAt: 1,
  });
  old.close();
  const tile = { type: "pane", id: "a", tabs: ["planner", "today", "focus"] };
  localStorage.setItem(
    "zenrich-tiles",
    JSON.stringify({ layout: { ...tile, active: "planner" }, focus: "a" }),
  );
  window.scrollTo = () => {};
  window.matchMedia = ((media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  })) as any;
  const { db, getSettings } = await import("../src/core/db");
  const { App } = await import("../src/ui/App");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<App />));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelector(".task-row")?.textContent).toContain("Report 1");
  });
  expect((await getSettings()).modules).toEqual(["library", "study"]);
  expect(await db.tasks.count()).toBe(1);
  expect(host.querySelector("main h1")?.textContent).toBe("Today");
  expect(host.textContent).toContain("Deadlines");
  expect(host.textContent).not.toMatch(/Planner|Focus timer/);
  await act(async () => root.unmount());
});
