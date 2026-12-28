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
  /** Answers status calls one by one; an Error is a helper that died. */
  statuses: [] as (Record<string, unknown> | Error)[],
  sizes: undefined as undefined | ((file: string) => number),
  written: [] as string[],
  bytes: [] as number[],
}));
vi.mock("../src/core/desktop-browser", async (original) => ({
  ...(await original<object>()),
  isDesktop: () => true,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => "/x/e.zip" }));
vi.mock("@tauri-apps/plugin-fs", () => ({
  writeFile: async (path: string, data: Uint8Array) => {
    native.written.push(path);
    native.bytes.push(data.length);
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (_: string, { method, params }: any) => {
    native.calls.push({ method, params });
    if (method === "export-sizes")
      return {
        sizes: params.files.map((f: any) =>
          native.sizes ? native.sizes(f.file) : 5_000_000,
        ),
      };
    if (method !== "status") return { state: "running" };
    const next = native.statuses.shift() ?? native.status;
    if (next instanceof Error) throw next.message;
    return next;
  },
}));

let root: Root | undefined, host: HTMLElement, toasts: string[], closed: number;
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
  Object.assign(native, {
    calls: [],
    written: [],
    bytes: [],
    status: { state: "done" },
    statuses: [],
    sizes: undefined,
  });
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
  await open();
});
async function open() {
  if (root) await act(async () => root!.unmount());
  root = createRoot(host);
  await act(async () =>
    root!.render(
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
}
afterEach(async () => {
  await act(async () => root!.unmount());
  root = undefined;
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

const alert = () => host.querySelector("[role=alert]")?.textContent;
/** `count` more materials with an original file, to fill several batches. */
async function materials(count: number) {
  const [archive] = await db.courseArchives.toArray();
  const [, one] = archive.items;
  await db.courseArchives.update(archive.id, {
    items: Array.from({ length: count }, (_, i) => ({
      ...one,
      id: `m${i}`,
      title: `m${i}`,
      order: i,
      files: [`arc-${i}/original.pdf`],
    })),
  });
  await open();
}

it("writes the texts again when the helper dies while copying", async () => {
  native.statuses = [new Error("Local helper disconnected.")];
  await press("Export zip");
  expect(native.written).toEqual(["/x/e.zip", "/x/e.zip"]);
  expect(native.bytes[1]).toBe(native.bytes[0]);
  expect(alert()).toBe(
    "The zip was saved with all texts, but its files could not be added. Local helper disconnected.",
  );
  expect([toasts, closed]).toEqual([[], 0]);
});

it("leaves a zip alone that the helper itself put back", async () => {
  native.status = { state: "error", error: "Not enough free disk space." };
  await press("Export zip");
  expect(native.written).toEqual(["/x/e.zip"]);
});

it("says so when the saved files cannot be checked", async () => {
  native.sizes = () => {
    throw new Error("Local helper unavailable.");
  };
  await open();
  expect(alert()).toContain("Local helper unavailable.");
  expect(host.textContent).not.toContain("None are saved on this computer.");
  await press("Export zip");
  expect(sent()).toEqual([]);
  expect(toasts).toEqual([
    "Export saved, but without the files kept on this computer.",
  ]);
});

it("counts the files already added when a later part fails or is stopped", async () => {
  await materials(1600);
  const done = { state: "done", result: { files: 1500, missing: 0 } };
  native.statuses = [done];
  native.status = { state: "error", error: "Not enough free disk space." };
  await press("Export zip");
  expect(alert()).toBe(
    "The zip was saved with all texts and 1,500 of 1,600 files, but the rest could not be added. Not enough free disk space.",
  );
  native.statuses = [done];
  native.status = { state: "running" };
  await press("Export zip");
  await press("Stop");
  native.status = { state: "paused" };
  await vi.waitFor(() =>
    expect(toasts).toEqual([
      "Stopped. The zip holds all texts and 1,500 of 1,600 files.",
    ]),
  );
});

it("reports files that are gone, before or during the export", async () => {
  native.sizes = (file) => (file === "audio.wav" ? 0 : 5_000_000);
  await materials(3);
  native.status = { state: "done", result: { files: 1, missing: 2 } };
  await press("Export zip");
  expect(toasts).toEqual([
    "Export saved. 2 files were no longer on this computer and are not in it.",
  ]);
  toasts = [];
  native.status = { state: "done", result: { files: 2, missing: 0 } };
  let n = 0;
  native.sizes = () => (n++ ? 5_000_000 : 0);
  await open();
  await press("Export zip");
  expect(toasts).toEqual([
    "Export saved. 1 file was no longer on this computer and is not in it.",
  ]);
});
