import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newRun } from "../src/study/model";
import { testLocks } from "./helpers/locks";
import { importWorkspace } from "../src/core/portable";
import { importCollection } from "../src/archive/import";
import { importDocument } from "../src/core/documents";
import { discoverAndSaveCourse } from "../src/archive/save";
import { zipSync, strToU8 } from "fflate";
import {
  db,
  getSettings,
  newNote,
  resetWorkspaceData,
  updateSettings,
} from "../src/core/db";
beforeEach(async () => {
  vi.stubGlobal("navigator", { locks: testLocks() });
  await db.delete();
  await db.open();
});
afterEach(() => vi.unstubAllGlobals());
it("preserves data when cross-window exclusion is unavailable", async () => {
  vi.stubGlobal("navigator", {});
  const note = newNote();
  await db.notes.add(note);
  await expect(resetWorkspaceData()).rejects.toThrow("Web Locks support");
  expect(await db.notes.get(note.id)).toEqual(note);
});
it("erases learning data but keeps the AI connection settings", async () => {
  await db.notes.add(newNote({ title: "Keep me?" }));
  await db.tasks.add({
    id: "t",
    title: "Task",
    course: "",
    due: "",
    done: false,
    createdAt: 1,
  });
  await updateSettings({
    provider: {
      ...(await getSettings()).provider,
      model: "kept-model",
    },
    studyExtraNoteIds: ["x"],
  });
  await resetWorkspaceData();
  expect(await db.notes.count()).toBe(0);
  expect(await db.tasks.count()).toBe(0);
  const settings = (await db.settings.get("main"))!;
  expect(settings.provider.model).toBe("kept-model");
  expect(settings.studyExtraNoteIds).toEqual([]);
});

it.each([
  "zenrich-collection",
  "zenrich-study-deadlines",
  "zenrich-workspace-import",
])(
  "preserves data while another context holds %s, even before a job is saved",
  async (name) => {
    const locks = testLocks();
    vi.stubGlobal("navigator", { locks });
    const note = newNote();
    await db.notes.add(note);
    await locks.request(name, { ifAvailable: true }, async () => {
      await expect(resetWorkspaceData()).rejects.toThrow(
        "before erasing workspace data",
      );
      expect(await db.notes.get(note.id)).toEqual(note);
    });
    await resetWorkspaceData();
    expect(await db.notes.count()).toBe(0);
  },
);

it.each([
  "backup.json",
  "backup.zenrich",
  "capture.json",
  "collection.json",
  "document.txt",
])(
  "refuses erasure throughout a pending %s import, then allows it after commit",
  async (name) => {
    vi.stubGlobal("navigator", { locks: testLocks() });
    const backup = {
      format: "zenrich",
      version: 2,
      exportedAt: "2026-11-14",
      notes: [newNote()],
      tasks: [],
      cards: [],
    };
    const capture = {
      format: "zenrich-capture",
      version: 1,
      title: "Capture",
      text: "Text",
      url: "https://portal.zen.ac.jp/",
      capturedAt: 1,
      site: "portal",
    };
    const collection = {
      id: "collection",
      courseId: "1",
      title: "Course",
      sourceUrl: "https://www.nnn.ed.nico/courses/1",
      chapters: [],
      items: [],
      createdAt: 1,
      updatedAt: 1,
      keepVideo: false,
    };
    const raw = JSON.stringify(
      name === "capture.json"
        ? capture
        : name === "collection.json"
          ? collection
          : backup,
    );
    const file = new File(
      [name === "document.txt" ? "Imported text" : raw],
      name,
    );
    let release!: () => void;
    const reading = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const read = async () => {
      started();
      await reading;
    };
    vi.spyOn(file, "text").mockImplementation(async () => {
      await read();
      return raw;
    });
    vi.spyOn(file, "arrayBuffer").mockImplementation(async () => {
      await read();
      const bytes =
        name === "backup.zenrich"
          ? zipSync({ "workspace.json": strToU8(raw) })
          : strToU8("Imported text");
      return bytes.buffer as ArrayBuffer;
    });
    const pending =
      name === "collection.json"
        ? importCollection(file)
        : name === "document.txt"
          ? importDocument(file)
          : importWorkspace(file);
    try {
      await entered;
      await expect(resetWorkspaceData()).rejects.toThrow("Wait for imports");
    } finally {
      release();
      await pending;
    }
    expect(
      (await db.notes.count()) + (await db.courseArchives.count()),
    ).toBeGreaterThan(0);
    await resetWorkspaceData();
    expect(await db.notes.count()).toBe(0);
    expect(await db.courseArchives.count()).toBe(0);
  },
);

it("refuses imports while another context erases and releases the lock after a failed import", async () => {
  const locks = testLocks();
  vi.stubGlobal("navigator", { locks });
  const file = new File(["invalid"], "backup.json");
  const clear = db.notes.clear.bind(db.notes);
  let competing: Promise<unknown> | undefined;
  const spy = vi.spyOn(db.notes, "clear").mockImplementation(() => {
    competing = expect(importWorkspace(file)).rejects.toThrow("erasure");
    return clear();
  });
  try {
    await resetWorkspaceData();
  } finally {
    spy.mockRestore();
  }
  await competing;
  await expect(importWorkspace(file)).rejects.toThrow();
  await resetWorkspaceData();
});

it("guards imports from an independent module context with the origin-wide lock", async () => {
  vi.stubGlobal("navigator", { locks: testLocks() });
  vi.resetModules();
  const { importWorkspace: otherImport } = await import("../src/core/portable");
  const { db: otherDb } = await import("../src/core/db");
  const file = new File([], "backup.json");
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  vi.spyOn(file, "text").mockImplementation(async () => {
    entered();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return JSON.stringify({
      format: "zenrich",
      version: 2,
      exportedAt: "2026-11-14",
      notes: [newNote()],
      tasks: [],
      cards: [],
    });
  });
  const pending = otherImport(file);
  try {
    await started;
    await expect(resetWorkspaceData()).rejects.toThrow("Wait for imports");
  } finally {
    release();
    try {
      await pending;
    } finally {
      otherDb.close();
    }
  }
  expect(await db.notes.count()).toBe(1);
  await resetWorkspaceData();
  expect(await db.notes.count()).toBe(0);
});

it("guards pending course discovery before it saves its first record", async () => {
  vi.stubGlobal("navigator", { locks: testLocks() });
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  vi.stubGlobal("fetch", async () => {
    entered();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return new Response(
      JSON.stringify({ course: { title: "Discovered course", chapters: [] } }),
    );
  });
  const pending = discoverAndSaveCourse(
    "1",
    new AbortController().signal,
    () => {},
  );
  try {
    await started;
    await expect(resetWorkspaceData()).rejects.toThrow("Wait for imports");
  } finally {
    release();
    await pending;
  }
  expect(await db.courseArchives.count()).toBe(1);
  await resetWorkspaceData();
  expect(await db.courseArchives.count()).toBe(0);
});

it("keeps the collection lock until clearing commits and refuses a new collector", async () => {
  const locks = testLocks();
  vi.stubGlobal("navigator", { locks });
  await db.notes.add(newNote());
  const clear = db.notes.clear.bind(db.notes);
  let competing: Promise<void> | undefined;
  const spy = vi.spyOn(db.notes, "clear").mockImplementation(() => {
    competing = locks.request(
      "zenrich-collection",
      { ifAvailable: true },
      (lock) => {
        expect(lock).toBeNull();
      },
    );
    return clear();
  });
  try {
    await resetWorkspaceData();
    await competing;
    expect(spy).toHaveBeenCalledOnce();
    expect(await db.notes.count()).toBe(0);
  } finally {
    spy.mockRestore();
  }
  await locks.request("zenrich-collection", { ifAvailable: true }, (lock) => {
    expect(lock).not.toBeNull();
  });
});

it.each(["running", "waiting"] as const)(
  "refuses erasure while background Study is %s between collections",
  async (status) => {
    const run = newRun({
      course: "/courses/1",
      originChapter: "/courses/1/chapters/1",
      chapters: [],
      scope: "chapter",
      start: 0,
      quizzes: true,
    });
    run.status = status;
    await db.studyRuns.add(run);
    const note = newNote();
    await db.notes.add(note);
    await expect(resetWorkspaceData()).rejects.toThrow("Stop Study");
    expect(await db.notes.get(note.id)).toEqual(note);
    expect(await db.studyRuns.get(run.id)).toEqual(run);
    await db.studyRuns.update(run.id, { status: "stopped" });
    await resetWorkspaceData();
    expect(await db.notes.count()).toBe(0);
    expect(await db.studyRuns.count()).toBe(0);
  },
);
