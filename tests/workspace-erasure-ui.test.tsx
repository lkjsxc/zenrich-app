// @vitest-environment jsdom
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  db,
  newNote,
  resetWorkspaceData,
  updateSettings,
} from "../src/core/db";
import { newRun } from "../src/study/model";
import { beginRun } from "../src/ai/runs";
import { App } from "../src/ui/App";
import { testLocks } from "./helpers/locks";
import { resetTileStore } from "../src/ui/tiles-state";

vi.mock("../src/study/session", async (original) => ({
  ...(await original<typeof import("../src/study/session")>()),
  prepareStudy: vi.fn(async () => {}),
}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement, locks: ReturnType<typeof testLocks>;
beforeEach(async () => {
  localStorage.clear();
  resetTileStore();
  location.hash = "";
  window.scrollTo = () => {};
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => fn());
  locks = testLocks();
  vi.stubGlobal("navigator", { locks });
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL() {
        return "blob:recording";
      }
      static revokeObjectURL() {}
    },
  );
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const waitFor = (assert: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {});
    assert();
  });
async function render(route: string, title: string) {
  location.hash = `#/${route}`;
  await act(async () => root.render(<App />));
  await waitFor(() =>
    expect(host.querySelector("main h1")?.textContent).toBe(title),
  );
}
async function click(text: string) {
  const button = [
    ...host.querySelectorAll<HTMLButtonElement>("main button"),
  ].find((b) => b.textContent?.trim() === text);
  expect(button).toBeTruthy();
  await act(async () => button!.click());
}
async function confirmErase() {
  await click("Erase data…");
  const input = host.querySelector<HTMLInputElement>("dialog input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "erase");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.querySelector<HTMLButtonElement>(".danger-solid")!.disabled).toBe(
    false,
  );
}

it.each([
  ["zenrich-workspace-import", "Wait for imports"],
  ["zenrich-collection", "Stop the active collection"],
  ["zenrich-study-deadlines", "Wait for Study deadline sync"],
])(
  "shows the %s refusal inside the erase dialog and allows retry",
  async (lock, reason) => {
    const note = newNote();
    await db.notes.add(note);
    await render("settings", "Settings");
    await confirmErase();
    const ai = beginRun("erase-test", false)!;
    await locks.request(lock, { ifAvailable: true }, async () => {
      await click("Erase everything");
      await waitFor(() =>
        expect(
          host.querySelector("dialog[open] [role=alert]")?.textContent,
        ).toContain(reason),
      );
      expect(await db.notes.get(note.id)).toEqual(note);
      expect(host.textContent).not.toContain(
        "All data on this device was erased.",
      );
    });
    // The refused erase left the running AI request alone; this one stops it.
    expect(ai.control.signal.aborted).toBe(false);
    await click("Erase everything");
    await waitFor(() => expect(host.querySelector("dialog")).toBeNull());
    expect(ai.control.signal.aborted).toBe(true);
    expect(await db.notes.count()).toBe(0);
    expect(host.textContent).toContain("All data on this device was erased.");
  },
);

it("shows the active Study refusal in the dialog and clears it when reopened", async () => {
  const run = newRun({
    course: "/courses/1",
    originChapter: "/courses/1/chapters/1",
    chapters: [],
    scope: "chapter",
    start: 0,
    quizzes: true,
  });
  run.status = "running";
  await db.studyRuns.add(run);
  await render("settings", "Settings");
  await confirmErase();
  await click("Erase everything");
  await waitFor(() =>
    expect(
      host.querySelector("dialog[open] [role=alert]")?.textContent,
    ).toContain("Stop Study"),
  );
  await click("Cancel");
  await click("Erase data…");
  expect(host.querySelector("dialog [role=alert]")).toBeNull();
  expect(host.querySelector<HTMLInputElement>("dialog input")!.value).toBe("");
});

function uploadAudio() {
  const input = host.querySelector<HTMLInputElement>(
    'input[type="file"][accept^="audio/"]',
  )!;
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new File(["audio"], "Lecture.wav", { type: "audio/wav" })],
  });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
it("refuses an audio upload during erasure without repopulating notes or media", async () => {
  await render("lectures", "Transcripts");
  await db.notes.add(newNote());
  const clear = db.notes.clear.bind(db.notes);
  vi.spyOn(db.notes, "clear").mockImplementation(() => {
    uploadAudio();
    return clear();
  });
  await act(async () => resetWorkspaceData());
  await waitFor(() =>
    expect(host.querySelector(".toast")?.textContent).toContain("erasure"),
  );
  expect(await db.notes.count()).toBe(0);
  expect(await db.media.count()).toBe(0);
  expect(host.textContent).not.toContain("Audio saved on this device.");
});

it("holds the audio import lock through commit and releases it for erasure", async () => {
  await render("lectures", "Transcripts");
  const add = db.media.add.bind(db.media);
  let refusal: Promise<unknown> | undefined;
  vi.spyOn(db.media, "add").mockImplementation((...args) => {
    refusal = expect(
      Dexie.ignoreTransaction(() => resetWorkspaceData()),
    ).rejects.toThrow("Wait for imports");
    return add(...args);
  });
  await act(async () => uploadAudio());
  await waitFor(() =>
    expect(host.querySelector(".toast")?.textContent).toContain("Audio saved"),
  );
  expect(refusal).toBeDefined();
  await refusal;
  const note = await db.notes.toCollection().first();
  expect(note?.kind).toBe("lecture");
  expect(await db.media.get(note!.mediaId!)).toMatchObject({
    name: "Lecture.wav",
    type: "audio/wav",
  });
  await act(async () => resetWorkspaceData());
  expect(await db.notes.count()).toBe(0);
  expect(await db.media.count()).toBe(0);
});

it.each([
  ["planner", "Planner", "Add task", "tasks", "put"],
  ["review", "Review", "Write a card", "cards", "bulkAdd"],
] as const)(
  "shows failed %s saves inside their dialog and supports retry",
  async (route, title, opener, table, method) => {
    await updateSettings({ modules: ["planner", "review"] });
    await render(route, title);
    await click(opener);
    for (const input of host.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement
    >("dialog [name]"))
      input.value = input.name === "due" ? "2026-11-15" : "Example";
    vi.spyOn(db[table], method).mockRejectedValueOnce(
      new Error("Storage is full. Free some space."),
    );
    const submit = async () =>
      act(async () => {
        host
          .querySelector("dialog form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          );
      });
    await submit();
    await waitFor(() =>
      expect(
        host.querySelector("dialog[open] [role=alert]")?.textContent,
      ).toContain("Storage is full"),
    );
    expect(await db[table].count()).toBe(0);
    await submit();
    await waitFor(() => expect(host.querySelector("dialog")).toBeNull());
    expect(await db[table].count()).toBe(1);
  },
);
