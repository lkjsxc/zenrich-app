import "fake-indexeddb/auto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
const state = vi.hoisted(() => ({
  files: new Map<string, string[]>(),
  calls: [] as { method: string; params: any }[],
  uploaded: [] as string[],
  busy: false,
}));
vi.mock("../src/archive/native", () => ({
  LocalArchive: class {
    connect = async () => {};
    close = () => {};
    async call(method: string, params: any) {
      state.calls.push({ method, params });
      if (method === "files")
        return { files: state.files.get(params.job) ?? [] };
      if (method === "status")
        return state.busy && params.job !== "prepare"
          ? { state: "running", stage: "Transcribing" }
          : {
              state: "done",
              result: { file: "transcript.md", audio: "audio.wav" },
            };
      if (method === "read-text")
        return {
          text: "[00:00–00:30] Completed lecture transcript.",
          done: true,
        };
      return {};
    }
    async upload(job: string, file: string, response: Response) {
      await response.arrayBuffer();
      state.uploaded.push(job);
      state.files.set(job, [...(state.files.get(job) ?? []), file]);
    }
  },
}));
import { db, newNote, resetWorkspaceData } from "../src/core/db";
import * as source from "../src/archive/source";
import * as documents from "../src/archive/documents";
import { documentSourceIdentity } from "../src/archive/documents";
import { newRun } from "../src/study/model";
import { testLocks } from "./helpers/locks";
import {
  runCollection,
  stopCollection,
  localText,
} from "../src/archive/runner";
import type { CourseArchive } from "../src/archive/model";

beforeEach(async () => {
  state.files.clear();
  state.calls = [];
  state.uploaded = [];
  state.busy = false;
  await Promise.all([
    db.notes.clear(),
    db.courseArchives.clear(),
    db.archiveJobs.clear(),
    db.studyRuns.clear(),
  ]);
  vi.stubGlobal("DOMParser", new JSDOM().window.DOMParser);
  vi.stubGlobal("navigator", {
    locks: testLocks(),
  });
});
afterEach(() => vi.unstubAllGlobals());
function sample(): CourseArchive {
  return {
    id: "collection",
    courseId: "1",
    title: "Course",
    sourceUrl: "https://www.nnn.ed.nico/courses/1",
    chapters: [],
    createdAt: 0,
    updatedAt: 0,
    keepVideo: false,
    items: [1, 2].map((n) => ({
      id: `1-${n}-audio-${n}`,
      courseId: "1",
      chapterId: String(n),
      materialId: String(n),
      chapterTitle: `Chapter ${n}`,
      title: `Lecture ${n}`,
      order: n,
      kind: "audio",
      sourceUrl: `https://www.nnn.ed.nico/contents/courses/1/chapters/${n}/movies/${n}`,
      selected: true,
      status: "pending",
      text: "",
      files: [],
    })),
  };
}
function responses(unavailable: () => boolean) {
  return vi.fn(async (url: string, options: RequestInit) => {
    expect(options.method).toBe("GET");
    if (url.includes("/movies/2?") && unavailable())
      return new Response("", { status: 503 });
    if (url.includes("/movies/"))
      return new Response(
        JSON.stringify({
          progress_status: "passed",
          permissions: { section_use: { active: true } },
          videos: [
            {
              files: {
                mp4: { url: "https://cdn-private.nnn.ed.nico/video.mp4" },
              },
            },
          ],
          references: [],
        }),
      );
    return new Response("video bytes");
  });
}
it.each([false, true])(
  "refuses erasure during a collection (Study-owned: %s), then erases after it finishes",
  async (studyOwned) => {
    const archive = sample();
    await db.courseArchives.add(archive);
    const owner = newRun({
      course: "/courses/1",
      originChapter: "/courses/1/chapters/1",
      chapters: [],
      scope: "chapter",
      start: 0,
      quizzes: true,
    });
    owner.status = "running";
    if (studyOwned) await db.studyRuns.add(owner);
    // Suspend an actual collector after it holds archive/job objects, as when
    // the user navigates away while a download is still in flight.
    let release!: () => void;
    const download = new Promise<void>((resolve) => (release = resolve));
    const fetcher = responses(() => false);
    vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
      await download;
      return fetcher(url, options);
    });
    const running = runCollection(
      archive.id,
      studyOwned ? { ownerRunId: owner.id } : {},
    );
    try {
      await vi.waitFor(async () =>
        expect((await db.courseArchives.get(archive.id))?.items[0].status).toBe(
          "downloading",
        ),
      );
      await expect(resetWorkspaceData()).rejects.toThrow(
        "Stop the active collection",
      );
      expect(await db.courseArchives.count()).toBe(1);
      expect((await db.archiveJobs.get(archive.id))?.status).toBe("running");
    } finally {
      release();
      await running;
    }
    expect(await db.notes.count()).toBe(2);
    if (studyOwned) await db.studyRuns.update(owner.id, { status: "stopped" });
    await resetWorkspaceData();
    expect(await db.notes.count()).toBe(0);
    expect(await db.courseArchives.count()).toBe(0);
    expect(await db.archiveJobs.count()).toBe(0);
  },
);
it("resumes from a later chapter without re-downloading or duplicating completed transcripts", async () => {
  let unavailable = true;
  const fetch = responses(() => unavailable);
  vi.stubGlobal("fetch", fetch);
  await db.courseArchives.add(sample());
  await runCollection("collection");
  expect((await db.archiveJobs.get("collection"))?.status).toBe("paused");
  expect(await db.notes.count()).toBe(1);
  expect(state.uploaded).toHaveLength(1);
  unavailable = false;
  await runCollection("collection");
  expect((await db.archiveJobs.get("collection"))?.status).toBe("done");
  expect(await db.notes.count()).toBe(2);
  expect(state.uploaded).toHaveLength(2);
  expect(
    fetch.mock.calls.filter(([u]) => u.includes("/movies/1?")),
  ).toHaveLength(1);
  await runCollection("collection");
  expect(state.uploaded).toHaveLength(2);
  expect(await db.notes.count()).toBe(2);
});
it("keeps an existing edited and archived transcript when a collection checkpoint is retried", async () => {
  vi.stubGlobal(
    "fetch",
    responses(() => false),
  );
  const collection = sample();
  collection.items = [collection.items[0]];
  const id = `archive-${collection.items[0].id}-${collection.id}`;
  await db.courseArchives.add(collection);
  await db.notes.add(
    newNote({
      id,
      title: "My lecture",
      body: "My edited transcript",
      pinned: true,
      archivedAt: 123,
    }),
  );
  await runCollection(collection.id);
  expect(await db.notes.get(id)).toMatchObject({
    title: "My lecture",
    body: "My edited transcript",
    pinned: true,
    archivedAt: 123,
  });
  expect((await db.courseArchives.get(collection.id))?.items[0]).toMatchObject({
    noteId: id,
    status: "done",
  });
  expect(await db.notes.count()).toBe(1);
});
it("stops local processing without advancing to the next material", async () => {
  vi.stubGlobal(
    "fetch",
    responses(() => false),
  );
  state.busy = true;
  await db.courseArchives.add(sample());
  const running = runCollection("collection");
  await vi.waitFor(async () =>
    expect((await db.archiveJobs.get("collection"))?.message).toBe(
      "Transcribing",
    ),
  );
  stopCollection("collection");
  await running;
  expect((await db.archiveJobs.get("collection"))?.status).toBe("paused");
  expect(state.uploaded).toHaveLength(1);
  expect(state.calls.some((c) => c.method === "cancel")).toBe(true);
  expect(await db.notes.count()).toBe(0);
});
it("does not start before the rate-limit retry time", async () => {
  await db.courseArchives.add(sample());
  await db.archiveJobs.put({
    id: "collection",
    archiveId: "collection",
    courseId: "1",
    status: "paused",
    itemId: "",
    stage: "",
    message: "Wait",
    updatedAt: 0,
    resumeAt: Date.now() + 60000,
  });
  await expect(runCollection("collection")).rejects.toThrow("retry time");
  expect(state.calls).toHaveLength(0);
});

it("imports every source into Library without requiring report instructions", async () => {
  const { importCollection } = await import("../src/archive/import");
  const data = sample();
  data.items = data.items.map((i) => ({
    ...i,
    status: "done",
    text: "Full saved transcript",
    files: ["private-file.wav"],
  }));
  const imported = await importCollection({
    ...data,
    apiKey: "must-not-import",
  });
  expect(imported.id).not.toBe(data.id);
  expect(await db.notes.count()).toBe(2);
  expect(imported.items.every((i) => i.files.length === 0 && i.noteId)).toBe(
    true,
  );
  expect((await db.notes.toArray()).map((n) => n.body)).toEqual([
    "Full saved transcript",
    "Full saved transcript",
  ]);
  expect(imported).not.toHaveProperty("apiKey");
});

it("re-discovery reuses the saved course and completed audio while adding newly unlocked sources", async () => {
  const { saveDiscoveredCourse } = await import("../src/archive/save");
  const saved = sample();
  saved.title = "My collection name";
  saved.items[0] = {
    ...saved.items[0],
    status: "done",
    text: "Preserved text",
    files: ["audio.wav"],
  };
  saved.items[1] = { ...saved.items[1], status: "missing", selected: false };
  await db.courseArchives.add(saved);
  await db.archiveJobs.put({
    id: saved.id,
    archiveId: saved.id,
    courseId: "1",
    status: "done",
    stage: "",
    itemId: "",
    message: "Done",
    updatedAt: 0,
  });
  const result = await saveDiscoveredCourse({
    ...sample(),
    id: "rediscovered",
  });
  expect(await db.courseArchives.count()).toBe(1);
  expect(result.id).toBe(saved.id);
  expect(result.title).toBe("My collection name");
  expect(result.items[0]).toMatchObject({
    status: "done",
    text: "Preserved text",
    files: ["audio.wav"],
  });
  expect(result.items[1]).toMatchObject({ status: "pending", selected: true });
  expect((await db.archiveJobs.get(saved.id))?.status).toBe("paused");
  await db.archiveJobs.update(saved.id, {
    status: "running",
    updatedAt: Date.now(),
  });
  await expect(saveDiscoveredCourse(sample())).rejects.toThrow(
    "Stop the active collection",
  );
  expect(await db.courseArchives.count()).toBe(1);
});

it("allows a run-owned subset collection without collecting unrelated lectures", async () => {
  const { newRun } = await import("../src/study/model");
  vi.stubGlobal(
    "fetch",
    responses(() => false),
  );
  const archive = sample();
  await db.courseArchives.put(archive);
  const r = newRun({
    course: "/courses/1",
    originChapter: "/courses/1/chapters/1",
    chapters: [],
    start: 0,
    scope: "chapter",
    quizzes: true,
  });
  r.status = "running";
  await db.studyRuns.put(r);
  await expect(runCollection(archive.id)).rejects.toThrow("Stop Study");
  await runCollection(archive.id, {
    ownerRunId: r.id,
    itemIds: [archive.items[0].id],
  });
  expect(state.uploaded).toHaveLength(1);
  const stored = (await db.courseArchives.get(archive.id))!;
  expect(stored.items.map((i) => i.status)).toEqual(["done", "pending"]);
  expect((await db.archiveJobs.get(archive.id))?.ownerRunId).toBe(r.id);
});
it("refuses a missing or stopped owning run", async () => {
  const archive = sample();
  await db.courseArchives.put(archive);
  await expect(
    runCollection(archive.id, {
      ownerRunId: "missing",
      itemIds: [archive.items[0].id],
    }),
  ).rejects.toThrow("no longer active");
  expect(state.calls).toHaveLength(0);
});
it("an external Stop cancels a run-owned transcription and preserves completed sources", async () => {
  const { newRun } = await import("../src/study/model");
  vi.stubGlobal(
    "fetch",
    responses(() => false),
  );
  state.busy = true;
  const archive = sample();
  await db.courseArchives.put(archive);
  const r = newRun({
    course: "/courses/1",
    originChapter: "/courses/1/chapters/1",
    chapters: [],
    start: 0,
    scope: "chapter",
    quizzes: true,
  });
  r.status = "running";
  await db.studyRuns.put(r);
  const control = new AbortController();
  const running = runCollection(archive.id, {
    ownerRunId: r.id,
    itemIds: [archive.items[0].id],
    signal: control.signal,
  });
  await vi.waitFor(async () =>
    expect((await db.archiveJobs.get(archive.id))?.message).toBe(
      "Transcribing",
    ),
  );
  control.abort();
  await running;
  expect(state.calls.some((c) => c.method === "cancel")).toBe(true);
  expect((await db.archiveJobs.get(archive.id))?.status).toBe("paused");
});

it("collects every HTML region, nested viewer and extensionless text attachment through the last line", async () => {
  const archive = sample();
  archive.items = [
    {
      ...archive.items[0],
      id: "material",
      kind: "document",
      sourceUrl: "https://www.nnn.ed.nico/material",
    },
  ];
  await db.courseArchives.add(archive);
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith("/material"))
      return new Response(
        '<main>Opening region</main><article>FINAL HTML REGION</article><iframe src="/embedded"></iframe>',
        { headers: { "Content-Type": "text/html" } },
      );
    if (url.endsWith("/embedded"))
      return new Response(
        '<main>Embedded material</main><a download href="/download?id=1">Read full text</a>',
        { headers: { "Content-Type": "text/html" } },
      );
    if (url.includes("/download?"))
      return new Response(
        "First line\n" +
          "Middle line\n".repeat(4000) +
          "FINAL ATTACHMENT SENTINEL",
        {
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Disposition": "attachment; filename=material.txt",
          },
        },
      );
    throw new Error(`Unexpected source ${url}`);
  });
  vi.stubGlobal("fetch", fetcher);
  await runCollection(archive.id);
  const saved = (await db.courseArchives.get(archive.id))!;
  expect(saved.items).toHaveLength(3);
  expect(saved.items.every((i) => i.status === "done")).toBe(true);
  expect(saved.items[0].text).toContain("FINAL HTML REGION");
  expect(saved.items[2].text).toContain("FINAL ATTACHMENT SENTINEL");
  expect(state.calls.some((c) => c.method === "ocr")).toBe(false);
  await runCollection(archive.id);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it("keeps only the exact surviving attachment subtrees in archive order on refresh", async () => {
  const archive = sample();
  const root = {
    ...archive.items[0],
    id: "page",
    kind: "document" as const,
    sourceUrl: "https://www.nnn.ed.nico/page",
    selected: false,
    status: "done" as const,
  };
  const first = await documentSourceIdentity("https://www.nnn.ed.nico/one");
  const second = await documentSourceIdentity("https://www.nnn.ed.nico/two");
  archive.items = [
    root,
    { ...root, id: "page-a0", selected: true, status: "pending" },
    { ...root, id: "page-a0-a1", sourceIdentity: second },
    { ...root, id: "page-a0-a10-a0" },
    { ...root, id: "page-a0-a01" },
    { ...root, id: "page-a0-a1x" },
    { ...root, id: "page-a0-a1-a-a" },
    { ...root, id: "page-a1" },
    { ...root, id: "page-a0-a0", sourceIdentity: first },
    { ...root, id: "page-a0-a0-a2-a3" },
  ];
  await db.courseArchives.add(archive);
  vi.stubGlobal(
    "fetch",
    async (url: string) =>
      new Response(
        url.endsWith("/page")
          ? '<iframe src="/nested"></iframe>'
          : '<iframe src="/one"></iframe><iframe src="/two"></iframe>',
        { headers: { "Content-Type": "text/html" } },
      ),
  );
  await runCollection(archive.id);
  const saved = (await db.courseArchives.get(archive.id))!;
  expect(saved.items[1].status).toBe("done");
  expect(saved.items.map((item) => item.id)).toEqual([
    "page",
    "page-a0",
    "page-a0-a1",
    "page-a0-a1-a-a",
    "page-a1",
    "page-a0-a0",
    "page-a0-a0-a2-a3",
  ]);
});
it("uses the first saved attachment for duplicate IDs and appends replacements in source order", async () => {
  const archive = sample();
  const page = {
    ...archive.items[0],
    id: "page",
    kind: "document" as const,
    sourceUrl: "https://www.nnn.ed.nico/page",
  };
  const first = await documentSourceIdentity("https://www.nnn.ed.nico/one");
  const second = await documentSourceIdentity("https://www.nnn.ed.nico/two");
  const saved = { ...page, selected: false, status: "done" as const };
  archive.items = [
    page,
    { ...saved, id: "page-a0", sourceIdentity: first, noteId: "keep" },
    { ...saved, id: "page-a1", sourceIdentity: first, noteId: "replace" },
    { ...saved, id: "page-a0", sourceIdentity: second, noteId: "duplicate" },
    { ...saved, id: "page-a1", sourceIdentity: second, noteId: "stale" },
    { ...saved, id: "page-a1-a0" },
    { ...saved, id: "page-a0-a0" },
  ];
  await db.courseArchives.add(archive);
  vi.stubGlobal(
    "fetch",
    async (url: string) =>
      new Response(
        url.endsWith("/page")
          ? '<iframe src="/one"></iframe><iframe src="/two"></iframe><iframe src="/three"></iframe>'
          : "<main>New document</main>",
        { headers: { "Content-Type": "text/html" } },
      ),
  );
  await runCollection(archive.id);
  const { items } = (await db.courseArchives.get(archive.id))!;
  expect(items.map((item) => item.id)).toEqual([
    "page",
    "page-a0",
    "page-a0",
    "page-a0-a0",
    "page-a1",
    "page-a2",
  ]);
  expect(items.slice(1, 3).map((item) => item.noteId)).toEqual([
    "keep",
    "duplicate",
  ]);
  expect(items[4].sourceIdentity).toBe(second);
  expect(state.uploaded).toEqual([
    "collection-page",
    "collection-page-a1",
    "collection-page-a2",
  ]);
});
it("checkpoints completed replacements when a later attachment identity fails", async () => {
  const archive = sample();
  const page = {
    ...archive.items[0],
    id: "page",
    kind: "document" as const,
    sourceUrl: "https://www.nnn.ed.nico/page",
  };
  const saved = { ...page, selected: false, status: "done" as const };
  archive.items = [
    page,
    { ...saved, id: "page-a0-a2" },
    { ...saved, id: "page-a1", noteId: "keep" },
    { ...saved, id: "page-a0", noteId: "old" },
    { ...saved, id: "page-a1-a0" },
    { ...saved, id: "page-a0", noteId: "duplicate" },
  ];
  await db.courseArchives.add(archive);
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response('<iframe src="/one"></iframe><iframe src="/two"></iframe>', {
        headers: { "Content-Type": "text/html" },
      }),
  );
  vi.stubGlobal("crypto", {
    randomUUID: () => "00000000-0000-4000-a000-000000000001",
    subtle: {
      digest: vi
        .fn()
        .mockResolvedValueOnce(new ArrayBuffer(32))
        .mockRejectedValueOnce(new Error("Local identity failure")),
    },
  });
  const now = vi.spyOn(Date, "now").mockReturnValue(123);
  try {
    await runCollection(archive.id);
  } finally {
    now.mockRestore();
  }
  const { items } = (await db.courseArchives.get(archive.id))!;
  expect(items).toMatchObject([
    { id: "page", status: "error", error: "Local identity failure" },
    { id: "page-a1", noteId: "keep" },
    { id: "page-a1-a0" },
    {
      id: "page-a0",
      status: "pending",
      sourceIdentity: "0".repeat(64),
      noteId: "00000000-0000-4000-a000-000000000001",
    },
  ]);
});
const pages = Array.from(
  { length: 8 },
  (_, i) => `https://example.invalid/${i}?v=1#page`,
);
const misses = Array.from(
  { length: 200 },
  (_, i) => `https://example.invalid/doc/${i}`,
);
const cycle =
  "This viewer links back to itself. Import its complete PDF or Office file manually.";
const invalid = "Invalid URL";
it.each<
  [
    name: string,
    assets: string[],
    count: number,
    error?: string,
    badPage?: number,
  ]
>([
  ["200 misses", misses, 208],
  ["no assets", [], 0, undefined, 7],
  ["different query", ["https://example.invalid/7?v=2"], 9],
  [
    "first hit skips malformed URLs",
    [pages[7].replace("#page", "#other"), "bad asset"],
    2,
    cycle,
    6,
  ],
  ["last hit after a miss", [misses[0], pages[0]], 10, cycle],
  ["malformed first ancestor", ["bad asset"], 1, invalid, 7],
  ["malformed asset before a malformed ancestor", ["bad asset"], 2, invalid, 6],
  ["malformed later ancestor", [misses[0]], 3, invalid, 6],
])(
  "checks attachment cycles lazily: %s",
  async (_, assets, count, error, badPage) => {
    const archive = sample();
    const urls = pages.map((url, i) => (i === badPage ? "bad ancestor" : url));
    archive.items = urls.map((sourceUrl, i) => ({
      ...archive.items[0],
      id: "page" + "-a0".repeat(i),
      kind: "document",
      sourceUrl,
      format: "html",
      selected: i === 7,
    }));
    const leaf = archive.items[7];
    // Keep existing children so a miss only collects the viewer.
    const identities = error
      ? []
      : await Promise.all(assets.map(documentSourceIdentity));
    identities.forEach((sourceIdentity, i) =>
      archive.items.push({
        ...leaf,
        id: leaf.id + "-a" + i,
        sourceIdentity,
        selected: false,
        status: "done",
      }),
    );
    await db.courseArchives.add(archive);
    const html = async () =>
      new Response("<main>Viewer</main>", {
        headers: {
          "Content-Type": "text/html",
          "Content-Disposition": "inline; filename=viewer.html",
        },
      });
    vi.spyOn(source, "readStudy").mockImplementation(html);
    vi.spyOn(source, "readMaterial").mockImplementation(html);
    const parsed: string[] = [];
    let checking = false;
    vi.spyOn(source, "extractHtml").mockImplementation((_, url) => {
      const i = urls.indexOf(url);
      checking = i === 7;
      return { text: "Viewer", assets: checking ? assets : [urls[i + 1]] };
    });
    // Count only the cycle inputs between extraction and identity hashing.
    const identity = documentSourceIdentity;
    vi.spyOn(documents, "documentSourceIdentity").mockImplementationOnce(
      async (url) => {
        checking = false;
        return identity(url);
      },
    );
    const inputs = new Set([...urls, ...assets]);
    vi.stubGlobal(
      "URL",
      class extends URL {
        constructor(value: string, base?: string) {
          if (checking && inputs.has(value)) parsed.push(value);
          super(value, base);
        }
      },
    );
    try {
      await runCollection(archive.id);
    } finally {
      vi.restoreAllMocks();
    }
    const { items } = (await db.courseArchives.get(archive.id))!;
    expect(items.map((item) => item.id)).toEqual(
      archive.items.map((item) => item.id),
    );
    expect(items[7].status).toBe(error ? "error" : "done");
    expect(items[7].error).toBe(error);
    expect(parsed.slice(0, 2)).toEqual(
      [urls[7], assets[0]].slice(0, Math.min(count, 2)),
    );
    expect(parsed.length).toBe(count);
    if (!error && assets.length) expect(new Set(parsed)).toEqual(inputs);
  },
);
it("stops nested HTML cycles instead of saving a misleading complete source", async () => {
  const archive = sample();
  archive.items = [
    {
      ...archive.items[0],
      id: "material",
      kind: "document",
      sourceUrl: "https://www.nnn.ed.nico/material",
    },
  ];
  await db.courseArchives.add(archive);
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        '<main>Partial introduction</main><iframe src="/material"></iframe>',
        { headers: { "Content-Type": "text/html" } },
      ),
  );
  await runCollection(archive.id);
  const saved = (await db.courseArchives.get(archive.id))!;
  expect(saved.items).toHaveLength(1);
  expect(saved.items[0].status).toBe("error");
  expect(saved.items[0].error).toContain("links back to itself");
  expect(await db.notes.count()).toBe(0);
});
it("does not mark unsupported binary attachments as successfully OCRed JPEGs", async () => {
  const archive = sample();
  archive.items = [
    {
      ...archive.items[0],
      id: "material",
      kind: "document",
      sourceUrl: "https://www.nnn.ed.nico/legacy.doc",
    },
  ];
  await db.courseArchives.add(archive);
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), {
        headers: { "Content-Type": "application/msword" },
      }),
  );
  await runCollection(archive.id);
  expect((await db.courseArchives.get(archive.id))?.items[0].status).toBe(
    "error",
  );
  expect(state.calls.some((c) => c.method === "ocr")).toBe(false);
  expect(await db.notes.count()).toBe(0);
});

it("reassembles every local text chunk including content beyond the first 32000 characters", async () => {
  const text = "Lecture text. ".repeat(6000) + "FINAL LOCAL TEXT SENTINEL";
  const call = vi.fn(async (_method, { offset }) => ({
    text: text.slice(offset, offset + 32000),
    next: offset + 32000,
    done: offset + 32000 >= text.length,
  }));
  expect(await localText({ call } as any, "job", "text.md")).toBe(text);
  expect(call).toHaveBeenCalledTimes(3);
});

it("names a reference by its page heading and each attachment by kind and position", async () => {
  const archive = sample();
  const lecture = { ...archive.items[0], id: "L", title: "01. Guidance" };
  archive.items = [
    { ...lecture, status: "done", text: "Transcript" },
    {
      ...lecture,
      id: "L-ref0",
      kind: "document",
      title: "01. Guidance · Materials 1",
      sourceUrl: "https://www.nnn.ed.nico/reference",
    },
  ];
  await db.courseArchives.add(archive);
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/movies/"))
      return new Response(
        JSON.stringify({
          progress_status: "passed",
          permissions: { section_use: { active: true } },
          videos: [],
          references: [{ content_urls: ["https://www.nnn.ed.nico/reference"] }],
        }),
        { headers: { "Content-Type": "application/json" } },
      );
    if (url.endsWith("/reference"))
      return new Response(
        '<html><head><title>{{SUBJECT}}</title></head><body><h1>Week 1 handout</h1><main>Overview</main><a download href="/notes.txt">Notes</a><a download href="/scores.csv">Scores</a></body></html>',
        { headers: { "Content-Type": "text/html" } },
      );
    return new Response(`Attachment ${url}`, {
      headers: { "Content-Type": "text/plain" },
    });
  });
  await runCollection(archive.id);
  const saved = (await db.courseArchives.get(archive.id))!;
  expect(saved.items.map((i) => [i.status, i.error])).toEqual(
    saved.items.map(() => ["done", undefined]),
  );
  expect(saved.items.map((i) => i.title)).toEqual([
    "01. Guidance",
    "01. Guidance · Week 1 handout",
    "01. Guidance · Week 1 handout · Document 1 of 2",
    "01. Guidance · Week 1 handout · Spreadsheet 2 of 2",
  ]);
  const notes = await db.notes.toArray();
  expect(notes.map((n) => n.title).sort()).toEqual([
    "01. Guidance · Week 1 handout",
    "01. Guidance · Week 1 handout · Document 1 of 2",
    "01. Guidance · Week 1 handout · Spreadsheet 2 of 2",
  ]);
  expect(saved.items.map((i) => i.id)).toEqual([
    "L",
    "L-ref0",
    "L-ref0-a0",
    "L-ref0-a1",
  ]);
});
