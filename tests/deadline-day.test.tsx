// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { db, updateSettings } from "../src/core/db";
import { App } from "../src/ui/App";
import { resetTileStore } from "../src/ui/tiles-state";

vi.mock("../src/study/session", async (original) => ({
  ...(await original<typeof import("../src/study/session")>()),
  prepareStudy: vi.fn(async () => {}),
}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const zone = process.env.TZ;
let root: Root, host: HTMLElement;
beforeEach(async () => {
  localStorage.clear();
  resetTileStore();
  window.scrollTo = () => {};
  window.matchMedia = ((media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  })) as any;
  await db.transaction("rw", db.tables, async () => {
    for (const table of db.tables) await table.clear();
  });
  await updateSettings({ modules: ["planner"] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});
async function open(place: string, timeZone: string, now: string) {
  process.env.TZ = timeZone;
  vi.useFakeTimers({
    toFake: ["Date", "setInterval", "clearInterval"],
    now: new Date(now),
  });
  location.hash = `#/${place}`;
  await act(async () => root.render(<App />));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelector(".task-row")).toBeTruthy();
  });
}
const task = (id: string, due: string) =>
  db.tasks.add({ id, title: id, course: "", due, done: false, createdAt: 1 });
const due = (title: string) => {
  const row = [...host.querySelectorAll(".task-row")].find(
    (r) => r.querySelector("strong")?.textContent === title,
  );
  const label = row?.querySelector(".due");
  return [label?.textContent, label?.className.trim()];
};

it("moves an open Today page to the new day at midnight", async () => {
  await task("report", "2026-12-31");
  await open("today", "Asia/Tokyo", "2026-12-31T23:59:30+09:00");
  expect(due("report")).toEqual(["Today", "due today"]);
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(due("report")).toEqual(["Dec 31", "due overdue"]);
  expect(host.querySelector("main")?.textContent).toContain(
    "Friday, January 1",
  );
});

it("judges Study deadlines by the date in Japan", async () => {
  await task("zenstudy:report:1:2", "2026-10-29");
  await task("zenstudy:report:1:3", "2026-10-30");
  await task("personal", "2026-10-29");
  // 12:00 on 29 October in New York is 01:00 on 30 October in Japan.
  await open("planner", "America/New_York", "2026-10-29T12:00:00-04:00");
  expect(due("zenstudy:report:1:2")).toEqual(["Oct 29", "due overdue"]);
  expect(due("zenstudy:report:1:3")).toEqual(["Today", "due today"]);
  expect(due("personal")).toEqual(["Today", "due today"]);
  const filter = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Today & overdue",
  )!;
  await act(async () => filter.click());
  expect(host.querySelectorAll(".task-row")).toHaveLength(3);
});
