import "fake-indexeddb/auto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  db,
  newNote,
  resetWorkspaceData,
  updateSettings,
} from "../src/core/db";
import { createWorkspaceArchive, importWorkspace } from "../src/core/portable";
import { testLocks } from "./helpers/locks";
import { newRun } from "../src/study/model";
import { DOCUMENT_EXTRACTION_VERSION } from "../src/core/document-formats";
import { precedingLecture } from "../src/archive/source";
import {
  collectPlayingLecture,
  prepareQuizContext,
} from "../src/study/context";
import { refreshArchive } from "../src/archive/model";
import { runCollection } from "../src/archive/runner";
import type { ArchiveItem, CourseArchive } from "../src/archive/model";
import { refreshDocumentExtraction } from "../src/archive/documents";
vi.mock("../src/archive/runner", () => ({
  runCollection: vi.fn(async (id, options) => {
    const a = (await db.courseArchives.get(id))!;
    for (const item of a.items)
      if (options.itemIds.includes(item.id)) {
        item.status = "done";
        if (item.kind !== "audio")
          item.extractionVersion = DOCUMENT_EXTRACTION_VERSION;
        item.text =
          item.kind === "audio"
            ? "[00:12] Lecture evidence"
            : "Page 2: attached evidence";
      }
    await db.courseArchives.put(a);
  }),
}));
const quiz = {
  title: "Question",
  statement: "Which?",
  questions: [
    {
      id: "q1",
      text: "Choose",
      kind: "single" as const,
      options: ["one", "two"],
    },
  ],
};
const makeRun = () => {
  const r = newRun({
    course: "/courses/1",
    originChapter: "/courses/1/chapters/2",
    chapters: [],
    scope: "chapter",
    start: 2,
    quizzes: true,
  });
  r.status = "running";
  r.checkpoint.materialUrl = "/courses/1/chapters/2/exercise/3";
  return r;
};
let sections: any[];
let references: string[];
let watched: string;
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  await Promise.all([
    db.courseArchives.clear(),
    db.archiveJobs.clear(),
    db.studyRuns.clear(),
    db.notes.clear(),
    db.settings.clear(),
  ]);
  vi.clearAllMocks();
  sections = [
    { id: 9, title: "Same title", resource_type: "movie", passed: true },
    {
      id: 2,
      title: "Same title",
      resource_type: "movie",
      passed: true,
      content_available: true,
    },
    { id: 3, title: "Quiz", resource_type: "exercise" },
    { id: 4, title: "Later", resource_type: "movie", passed: true },
  ];
  references = ["https://www.nnn.ed.nico/reference.pdf"];
  watched = "passed";
  fetcher = vi.fn(
    async (url: string) =>
      new Response(
        JSON.stringify(
          url.includes("/movies/")
            ? {
                progress_status: watched,
                permissions: { section_use: { active: true } },
                videos: [],
                references: references.map((url) => ({ content_urls: [url] })),
              }
            : { chapter: { id: 2, title: "Chapter", sections } },
        ),
      ),
  );
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("navigator", {
    locks: testLocks(),
  });
});
afterEach(() => vi.unstubAllGlobals());
const prepare = (r = makeRun(), signal = new AbortController().signal) =>
  prepareQuizContext(r, quiz, signal, async () => {});
it("refuses erasure during offscreen context preparation before a collection job exists", async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => (entered = resolve));
  const blocked = new Promise<void>((resolve) => (release = resolve));
  const work = prepareQuizContext(
    makeRun(),
    quiz,
    new AbortController().signal,
    async () => {
      entered();
      await blocked;
    },
  );
  try {
    await started;
    expect(await db.archiveJobs.count()).toBe(0);
    await expect(resetWorkspaceData()).rejects.toThrow(
      "Stop the active collection",
    );
  } finally {
    release();
    await work;
  }
  expect(await db.courseArchives.count()).toBe(1);
  await resetWorkspaceData();
  expect(await db.courseArchives.count()).toBe(0);
});
it("resolves the nearest movie by official ID and order despite duplicate titles", async () => {
  const item = await precedingLecture(
    makeRun().checkpoint.materialUrl,
    new AbortController().signal,
  );
  expect(item.materialId).toBe("2");
  const result = await prepare();
  expect(result.context.sources.map((s) => s.id)).toEqual([
    "1-2-audio-2",
    "1-2-audio-2-ref0",
  ]);
  expect(result.context.prompt).toContain("Lecture evidence");
  expect(result.context.prompt).toContain("attached evidence");
  expect(JSON.parse(result.context.prompt)).toEqual({
    quiz,
    notes: result.notes,
  });
  expect(result.context.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(runCollection).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      ownerRunId: expect.any(String),
      itemIds: ["1-2-audio-2", "1-2-audio-2-ref0"],
      locked: true,
    }),
  );
});
it("collects the lecture while it plays, so the quiz after it is ready at once", async () => {
  const r = makeRun();
  sections[1].passed = false;
  watched = "watching";
  await collectPlayingLecture(
    r,
    "/courses/1/chapters/2/movie/2",
    new AbortController().signal,
    async () => {},
  );
  expect(runCollection).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    expect.objectContaining({
      itemIds: ["1-2-audio-2", "1-2-audio-2-ref0"],
      playing: "1-2-audio-2",
    }),
  );
  // Reading the course again before the video is finished keeps the text.
  const [saved] = await db.courseArchives.toArray();
  const again = refreshArchive({ ...saved, items: [] }, saved);
  expect(again.items.map((i) => [i.id, i.status])).toEqual([
    ["1-2-audio-2", "done"],
    ["1-2-audio-2-ref0", "done"],
  ]);
  sections[1].passed = true;
  watched = "passed";
  const { notes } = await prepare(r);
  expect(notes).toContain("Lecture evidence");
  expect(runCollection).toHaveBeenCalledOnce();
});
it("leaves an excluded lecture to the quiz, and other unwatched videos alone", async () => {
  await prepare();
  const [saved] = await db.courseArchives.toArray();
  saved.items[0].selected = false;
  saved.items[0].status = "pending";
  await db.courseArchives.put(saved);
  vi.mocked(runCollection).mockClear();
  await collectPlayingLecture(
    makeRun(),
    "/courses/1/chapters/2/movie/2",
    new AbortController().signal,
    async () => {},
  );
  expect(runCollection).not.toHaveBeenCalled();
  watched = "watching";
  await expect(prepare()).rejects.toThrow("no longer marks this video");
});
it("reuses cached text and student edits; appends persistent extra notes", async () => {
  const first = await prepare();
  const archive = (await db.courseArchives.toArray())[0];
  archive.items[0].noteId = "edited";
  await db.notes.put(
    newNote({ id: "edited", title: "Edited", body: "My corrected lecture" }),
  );
  await db.notes.put(
    newNote({ id: "extra", title: "Extra", body: "My extra evidence" }),
  );
  await updateSettings({ studyExtraNoteIds: ["extra", "edited"] });
  await db.courseArchives.put(archive);
  const second = await prepare();
  expect(runCollection).toHaveBeenCalledTimes(1);
  expect(second.notes).toContain("My corrected lecture");
  expect(second.notes).toContain("My extra evidence");
  expect(second.notes.match(/My corrected lecture/g)).toHaveLength(1);
  expect(second.context.fingerprint).not.toBe(first.context.fingerprint);
});
it("still uses corrected lecture materials after a backup is restored", async () => {
  await prepare();
  const archive = (await db.courseArchives.toArray())[0];
  archive.items[1].noteId = "handout";
  await db.courseArchives.put(archive);
  await db.notes.put(newNote({ id: "handout", body: "My corrected handout" }));
  const backup = await createWorkspaceArchive();
  await db.notes.clear();
  await db.courseArchives.clear();
  await importWorkspace(
    new File([backup.buffer as ArrayBuffer], "backup.zenrich"),
  );
  const restored = await prepare();
  expect(restored.notes).toContain("My corrected handout");
  expect(runCollection).toHaveBeenCalledTimes(1);
});
it("does not substitute an older passed lecture when the nearest is incomplete", async () => {
  sections[1].passed = false;
  await expect(prepare()).rejects.toThrow("watched");
  expect(runCollection).not.toHaveBeenCalled();
});
it("fails closed for missing/ambiguous quiz identity, no preceding lecture and cross-course state", async () => {
  sections.unshift(sections[2]);
  await expect(prepare()).rejects.toThrow("official chapter order");
  sections = [sections[0]];
  await expect(prepare()).rejects.toThrow("No preceding lecture");
  const r = makeRun();
  r.checkpoint.materialUrl = "/courses/3/chapters/2/exercise/3";
  sections.unshift({
    id: 1,
    title: "movie",
    resource_type: "movie",
    passed: true,
  });
  await expect(prepare(r)).rejects.toThrow("does not belong");
});
it("does not call collection after cancellation", async () => {
  vi.clearAllMocks();
  const c = new AbortController();
  c.abort();
  await expect(prepare(makeRun(), c.signal)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  expect(runCollection).not.toHaveBeenCalled();
});
it("pauses when an attached document cannot be collected", async () => {
  vi.mocked(runCollection).mockImplementationOnce(async (id) => {
    const a = (await db.courseArchives.get(id))!;
    a.items[0].status = "done";
    a.items[0].text = "Lecture only";
    a.items[1].status = "error";
    a.items[1].error = "Locked attachment";
    await db.courseArchives.put(a);
  });
  await expect(prepare()).rejects.toThrow("Locked attachment");
});
it("keeps the lecture when one of its pictures shows no text", async () => {
  const collected = (format: string, error: string) =>
    vi.mocked(runCollection).mockImplementationOnce(async (id) => {
      const a = (await db.courseArchives.get(id))!;
      for (const item of a.items) {
        item.status = "done";
        item.text = "Lecture evidence";
      }
      const page = a.items[1];
      page.extractionVersion = DOCUMENT_EXTRACTION_VERSION;
      a.items = a.items.filter((i) => i.id !== `${page.id}-a0`);
      a.items.push({
        ...page,
        id: `${page.id}-a0`,
        format,
        status: "error",
        text: "",
        error,
      });
      await db.courseArchives.put(a);
    });
  const wordless =
    "No readable text was found. Try a clearer scan or select OCR every page.";
  collected("gif", wordless);
  const { notes } = await prepare();
  expect(notes).toContain("Lecture evidence");
  expect(notes).toContain("A picture without readable text");
  // One that was never fetched, or a document, is still a gap.
  collected("gif", "Study returned 404.");
  await expect(prepare()).rejects.toThrow("Study returned 404.");
  collected("pdf", wordless);
  await expect(prepare()).rejects.toThrow("No readable text");
});
it("does not report a playing lecture as failed over a picture without text", async () => {
  const collected = (error: string) =>
    vi.mocked(runCollection).mockImplementationOnce(async (id) => {
      const a = (await db.courseArchives.get(id))!;
      for (const item of a.items) {
        item.status = "done";
        item.text = "Lecture evidence";
        if (item.kind !== "audio")
          item.extractionVersion = DOCUMENT_EXTRACTION_VERSION;
      }
      const page = a.items[1];
      a.items = a.items.filter((i) => i.id !== `${page.id}-a0`);
      a.items.push({
        ...page,
        id: `${page.id}-a0`,
        format: "png",
        status: "error",
        text: "",
        error,
      });
      await db.courseArchives.put(a);
    });
  const play = () =>
    collectPlayingLecture(
      makeRun(),
      "/courses/1/chapters/2/movie/2",
      new AbortController().signal,
      async () => {},
    );
  watched = "watching";
  collected("No readable text was found. Try a clearer scan.");
  await expect(play()).resolves.toBeUndefined();
  // One that could not be fetched is still a gap.
  collected("Study returned 404.");
  await expect(play()).rejects.toThrow("Study returned 404.");
});
it("excludes obsolete and unrelated source texts from the prompt", async () => {
  await prepare();
  const a = (await db.courseArchives.toArray())[0];
  a.items.push({ ...a.items[0], id: "unrelated", text: "SECRET_UNRELATED" });
  await db.courseArchives.put(a);
  references = [];
  const result = await prepare();
  expect(result.notes).not.toContain("attached evidence");
  expect(result.notes).not.toContain("SECRET_UNRELATED");
  expect(result.context.sources).toHaveLength(1);
});
it("shows the helper setup error when collection pauses before its first item", async () => {
  vi.mocked(runCollection).mockImplementationOnce(async (id) => {
    await db.archiveJobs.put({
      id,
      archiveId: id,
      courseId: "1",
      status: "paused",
      stage: "prepare",
      itemId: "",
      updatedAt: Date.now(),
      message: "Local processing disconnected. Install the local helper.",
    });
  });
  await expect(prepare()).rejects.toThrow("Install the local helper");
});
it("does not reuse an old edited document when its attachment URL changes", async () => {
  await prepare();
  const a = (await db.courseArchives.toArray())[0];
  a.items[1].noteId = "previous-attachment";
  await db.notes.put(
    newNote({ id: "previous-attachment", body: "Old document edits" }),
  );
  await db.courseArchives.put(a);
  references = ["https://www.nnn.ed.nico/replacement.pdf"];
  const current = await prepare();
  expect(current.notes).not.toContain("Old document edits");
  expect(current.notes).toContain("attached evidence");
  expect((await db.notes.get("previous-attachment"))?.body).toBe(
    "Old document edits",
  );
});

it("refreshes legacy partial documents while preserving earlier edited notes", async () => {
  await prepare();
  const archive = (await db.courseArchives.toArray())[0];
  const material = archive.items.find((i) => i.kind === "document")!;
  material.extractionVersion = undefined;
  material.text = "Only the old first part";
  material.noteId = "my-old-material";
  await db.notes.add(
    newNote({ id: material.noteId, body: "My old corrections" }),
  );
  await db.courseArchives.put(archive);
  const refreshed = await prepare();
  expect(refreshed.notes).not.toContain("Only the old first part");
  expect(refreshed.notes).not.toContain("My old corrections");
  expect(refreshed.notes).toContain("attached evidence");
  expect((await db.notes.get("my-old-material"))?.body).toBe(
    "My old corrections",
  );
  expect(runCollection).toHaveBeenCalledTimes(2);
});

it("reads a collected file again only if the new extractor reads its kind differently", () => {
  const item = (id: string, extractionVersion: number, format?: string) =>
    ({
      id,
      kind: "document",
      status: "done",
      text: "old",
      noteId: id,
      extractionVersion,
      format,
    }) as ArchiveItem;
  const archive = {
    items: [
      item("page", 2, "html"),
      item("page-a1", 2, "pdf"),
      item("slides", 2, "pptx"),
      item("unknown", 2),
      item("older", 1, "html"),
      item("new", 3, "pdf"),
    ],
  } as CourseArchive;
  refreshDocumentExtraction(archive, () => true);
  expect(
    archive.items.filter((i) => i.status === "pending").map((i) => i.id),
  ).toEqual(["page-a1", "unknown", "older"]);
  expect(archive.items).toHaveLength(6);
});

it("re-extracts an extensionless attachment when only its document selector changes", async () => {
  references = ["https://www.nnn.ed.nico/download?id=1&token=first"];
  await prepare();
  references = ["https://www.nnn.ed.nico/download?id=1&token=rotated"];
  await prepare();
  expect(runCollection).toHaveBeenCalledTimes(1);
  references = ["https://www.nnn.ed.nico/download?id=2&token=rotated"];
  await prepare();
  expect(runCollection).toHaveBeenCalledTimes(2);
});
it("titles several lecture references by position instead of repeating Materials 1", async () => {
  references = [
    "https://www.nnn.ed.nico/reference.pdf",
    "https://www.nnn.ed.nico/second.pdf",
  ];
  const result = await prepare();
  expect(result.context.sources.map((s) => s.title)).toEqual([
    "Same title",
    "Same title · Lecture materials 1 of 2",
    "Same title · Lecture materials 2 of 2",
  ]);
  expect(result.notes).not.toContain("Materials 1\n");
});
