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
let root: Root, host: HTMLElement;
beforeEach(async () => {
  localStorage.clear();
  resetTileStore();
  location.hash = "";
  window.scrollTo = () => {};
  window.matchMedia = ((media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  })) as any;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  await db.transaction("rw", db.tables, async () => {
    for (const table of db.tables) await table.clear();
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
async function render(modules: string[]) {
  await updateSettings({ modules });
  await act(async () => root.render(<App />));
  await waitFor(() => expect(host.querySelector(".first-step")).toBeTruthy());
}
const waitFor = (assert: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {});
    assert();
  });
const button = (text: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("main button")].find(
    (b) => b.textContent?.trim() === text,
  );
async function click(text: string) {
  expect(button(text)).toBeTruthy();
  await act(async () => button(text)!.click());
}

const combinations = Array.from({ length: 8 }, (_, bits) =>
  ["planner", "library", "study"].filter((_, bit) => bits & (1 << bit)),
);
it.each(combinations.map((modules) => ({ modules })))(
  "offers only usable onboarding actions with $modules enabled",
  async ({ modules }) => {
    await render(modules);
    expect(!!button("Add your first task")).toBe(modules.includes("planner"));
    expect(!!button("write a note")).toBe(modules.includes("library"));
    expect(!!button("import a document in Library")).toBe(
      modules.includes("library"),
    );
    expect(!!button("set up Study")).toBe(modules.includes("study"));
    expect(button("Customize tools")).toBeTruthy();
    expect(await db.notes.count()).toBe(0);
    expect(await db.tasks.count()).toBe(0);
  },
);

it("keeps the first task visible in Today when Planner is enabled", async () => {
  await render(["planner"]);
  await click("Add your first task");
  const title = host.querySelector<HTMLInputElement>('input[name="title"]')!;
  title.value = "Read the first chapter";
  await act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await waitFor(() =>
    expect(host.querySelector(".task-row")?.textContent).toContain(title.value),
  );
  expect(await db.tasks.count()).toBe(1);
  expect(host.querySelector(".first-step")).toBeNull();
});

it("opens the new note editor with Library enabled and Planner disabled", async () => {
  await render(["library"]);
  await click("write a note");
  await waitFor(() =>
    expect(host.querySelector("input.note-title")).toBeTruthy(),
  );
  expect(await db.notes.count()).toBe(1);
  expect(location.hash).toBe("#/library");
  expect(host.querySelector("main h1")?.textContent).not.toBe(
    "Customize tools",
  );
});

it("opens Library imports when Planner is disabled", async () => {
  await render(["library"]);
  await click("import a document in Library");
  expect(location.hash).toBe("#/library");
  expect(host.querySelector("main h1")?.textContent).toBe("Library");
});

it("offers a useful next step when all onboarding tools are disabled", async () => {
  await render([]);
  await click("Customize tools");
  expect(location.hash).toBe("#/toolkit");
  expect(host.querySelector("main h1")?.textContent).toBe("Customize tools");
  expect(await db.notes.count()).toBe(0);
  expect(await db.tasks.count()).toBe(0);
});
