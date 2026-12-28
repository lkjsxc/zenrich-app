// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppContext, type AppContextType } from "../src/ui/context";
import { ExportCourses } from "../src/ui/ExportCourses";
import { db } from "../src/core/db";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const native = vi.hoisted(() => ({
  calls: [] as { method: string; params: any }[],
  status: { state: "done" } as Record<string, unknown>,
  written: [] as string[],
}));
vi.mock("../src/core/desktop-browser", async (original) => ({
  ...(await original<object>()),
  isDesktop: () => true,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => "/x/e.zip" }));
vi.mock("@tauri-apps/plugin-fs", () => ({
  writeFile: async (path: string) => void native.written.push(path),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (_: string, { method, params }: any) => {
    native.calls.push({ method, params });
    if (method === "export-sizes")
      return { sizes: params.files.map(() => 5_000_000) };
    return method === "status" ? native.status : { state: "running" };
  },
}));

let root: Root, host: HTMLElement, toasts: string[], closed: number;
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 10));
  });
const box = (label: string) =>
  [...host.querySelectorAll("label")]
    .find((l) => l.textContent?.includes(label))!
    .querySelector("input")!;
const press = async (label: string) => {
  const b = [...host.querySelectorAll("button")].find(
    (x) => x.textContent?.trim() === label,
  )!;
  await act(async () => b.click());
  await settle();
};
const sent = () =>
  native.calls
    .filter((c) => c.method === "export-files")
    .flatMap((c) => c.params.files.map((f: any) => f.file));

beforeEach(async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {};
  Object.assign(native, { calls: [], written: [], status: { state: "done" } });
  await db.delete();
  await db.open();
  await db.courseArchives.add({
    id: "arc",
    courseId: "1",
    title: "倫理",
    sourceUrl: "",
    chapters: [{ id: "2", title: "第1章", order: 0 }],
    items: (["audio", "document"] as const).map((kind, order) => ({
      id: kind,
      courseId: "1",
      chapterId: "2",
      materialId: "9",
      chapterTitle: "第1章",
      title: kind,
      order,
      kind,
      sourceUrl: "",
      selected: true,
      status: "done",
      text: "本文",
      files: [kind === "audio" ? "arc-a-v0/audio.wav" : "arc-b/original.pdf"],
    })),
    createdAt: 1,
    updatedAt: 1,
    keepVideo: true,
  });
  toasts = [];
  closed = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <AppContext.Provider
        value={
          { notify: (t: string) => toasts.push(t) } as unknown as AppContextType
        }
      >
        <ExportCourses onClose={() => closed++} />
      </AppContext.Provider>,
    ),
  );
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as any).__TAURI_INTERNALS__;
});

it("leaves videos and audio out unless they are switched on", async () => {
  expect(box("Original files").checked).toBe(true);
  expect(box("Audio recordings").checked).toBe(false);
  expect(box("Videos").checked).toBe(false);
  expect(box("Videos").disabled).toBe(false);
  await press("Export zip");
  expect(native.written).toEqual(["/x/e.zip"]);
  expect(sent()).toEqual(["original.pdf"]);
  expect([toasts, closed]).toEqual([["Export saved."], 1]);
});

it("adds videos when asked, and says so when files could not be added", async () => {
  await act(async () => box("Videos").click());
  native.status = { state: "error", error: "Not enough free disk space." };
  await press("Export zip");
  expect(sent()).toEqual(["video.input", "original.pdf"]);
  expect(host.querySelector("[role=alert]")?.textContent).toBe(
    "The zip was saved with all texts, but its files could not be added. Not enough free disk space.",
  );
  expect(closed).toBe(0);
});
