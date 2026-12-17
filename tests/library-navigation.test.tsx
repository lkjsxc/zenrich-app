// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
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
  vi.resetModules();
  location.hash = "";
  window.scrollTo = () => {};
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as any;
  const { db, newNote } = await import("../src/core/db");
  await db.delete();
  await db.open();
  await db.notes.bulkAdd([
    newNote({ id: "a", title: "Page A", updatedAt: 2 }),
    newNote({
      id: "b",
      title: "Transcript B",
      kind: "transcript",
      updatedAt: 1,
    }),
  ]);
  host = document.createElement("div");
  document.body.append(host);
  const { App } = await import("../src/ui/App");
  root = createRoot(host);
  await act(async () => root.render(<App />));
  await vi.waitFor(() => expect(host.querySelector("main#main")).toBeTruthy());
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
};
const nav = (label: string) =>
  [...host.querySelectorAll("button.nav-item")].find((b) =>
    b.textContent?.includes(label),
  );
const editorTitle = () =>
  (host.querySelector("input.note-title") as HTMLInputElement | null)?.value;
it("opens the chosen page from Today, not a filtered list", async () => {
  await vi.waitFor(() =>
    expect(host.querySelector(".note-preview")).toBeTruthy(),
  );
  const rows = [...host.querySelectorAll(".note-preview")];
  await click(rows.find((r) => r.textContent?.includes("Transcript B")));
  expect(editorTitle()).toBe("Transcript B");
});
it("does not reopen an old page when Library is chosen from the navigation", async () => {
  await click(nav("Library"));
  await vi.waitFor(() =>
    expect(host.querySelector(".library-row")).toBeTruthy(),
  );
  await click(host.querySelector(".library-row"));
  expect(editorTitle()).toBe("Page A");
  await click(nav("Today"));
  await click(nav("Library"));
  expect(editorTitle()).toBeUndefined();
  expect(host.querySelector(".library-row")).toBeTruthy();
});
it("opens a different page after one was already open", async () => {
  await click(nav("Library"));
  await vi.waitFor(() =>
    expect(host.querySelector(".library-row")).toBeTruthy(),
  );
  await click(host.querySelector(".library-row"));
  await click(nav("Today"));
  await vi.waitFor(() =>
    expect(host.querySelector(".note-preview")).toBeTruthy(),
  );
  await click(
    [...host.querySelectorAll(".note-preview")].find((r) =>
      r.textContent?.includes("Transcript B"),
    ),
  );
  expect(editorTitle()).toBe("Transcript B");
});
