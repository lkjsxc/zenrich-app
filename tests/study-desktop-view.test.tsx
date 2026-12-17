// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { defaultSettings } from "../src/core/schema";
import { newRun, type RunRecord } from "../src/study/model";

const mocks = vi.hoisted(() => ({
  runs: [] as RunRecord[],
  calls: [] as { command: string; args: any }[],
  go: [] as string[],
}));
vi.mock("dexie-react-hooks", () => ({ useLiveQuery: () => mocks.runs }));
vi.mock("../src/ui/context", () => ({
  useApp: () => ({
    settings: defaultSettings,
    notes: [],
    run: async (work: () => Promise<void>) => work(),
    go: (route: string) => mocks.go.push(route),
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: any) => {
    mocks.calls.push({ command, args });
    if (command === "browser_views") return { tabs: [], active: null };
    if (command === "browser_open") return "university-tab-1";
    return undefined;
  }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement;
beforeEach(() => {
  (window as any).__TAURI_INTERNALS__ = {};
  mocks.calls.length = 0;
  mocks.go.length = 0;
  const run = newRun({
    course: "/courses/100",
    courseTitle: "Environmental Anthropology",
    chapters: [],
    originChapter: "/courses/100/chapters/5",
    start: 0,
    scope: "course",
    quizzes: false,
  });
  run.status = "paused";
  run.checkpoint.chapter = "/courses/100/chapters/5";
  run.checkpoint.message = "Paused. Resume when ready.";
  mocks.runs = [run];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as any).__TAURI_INTERNALS__;
});

it("shows the run in the Browser and what its quiz answers use", async () => {
  const { Study } = await import("../src/modules/Study");
  await act(async () => root.render(<Study />));
  expect(host.textContent).toContain("Transcripts");
  expect(host.textContent).toContain("Save transcripts as you go");
  expect(host.textContent).toContain("How it works");
  // Desktop runs answer quizzes: the choice, its connection and the request.
  expect(host.textContent).toContain("Answer quizzes with AI");
  expect(host.textContent).toContain("Primary connection");
  expect(host.textContent).toContain("What is sent to the AI");
  expect(host.textContent).toContain("0 AI answers requested so far");
  // Connections are managed in Settings, not in a second card here.
  expect(host.textContent).not.toContain("Manage connections");
  expect(host.textContent).toContain(
    "Continue in Browser, then choose Resume saved run.",
  );
});

it("continues the saved chapter in the Browser", async () => {
  const { Study } = await import("../src/modules/Study");
  await act(async () => root.render(<Study />));
  const button = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Continue in Browser",
  )!;
  await act(async () => button.click());
  await vi.waitFor(() => expect(mocks.go).toEqual(["browser"]));
  expect(mocks.calls.find((c) => c.command === "browser_open")?.args).toEqual({
    url: "https://www.nnn.ed.nico/courses/100/chapters/5",
  });
});
