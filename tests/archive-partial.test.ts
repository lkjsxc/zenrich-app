import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
const state = vi.hoisted(() => ({ speech: "" }));
vi.mock("../src/archive/native", () => ({
  LocalArchive: class {
    connect = async () => {};
    close = () => {};
    async call(method: string) {
      if (method === "files") return { files: [] };
      if (method === "status")
        return {
          state: "done",
          result: { file: "transcript.md", audio: "audio.wav" },
        };
      if (method === "read-text") return { text: state.speech, done: true };
      return {};
    }
    async upload(_job: string, _file: string, response: Response) {
      await response.arrayBuffer();
    }
  },
}));
import { db } from "../src/core/db";
import { importCollection } from "../src/archive/import";
import { buildReportPrompt } from "../src/archive/prompt";
import { runCollection } from "../src/archive/runner";
import type { ArchiveItem, CourseArchive } from "../src/archive/model";
import { testLocks } from "./helpers/locks";

beforeEach(async () => {
  await Promise.all([
    db.notes.clear(),
    db.courseArchives.clear(),
    db.archiveJobs.clear(),
    db.studyRuns.clear(),
  ]);
  vi.stubGlobal("DOMParser", new JSDOM().window.DOMParser);
  vi.stubGlobal("navigator", { locks: testLocks() });
});
afterEach(() => vi.unstubAllGlobals());

function collection(item: Partial<ArchiveItem>): CourseArchive {
  return {
    id: "collection",
    courseId: "1",
    title: "Course",
    sourceUrl: "https://www.nnn.ed.nico/courses/1",
    chapters: [],
    createdAt: 0,
    updatedAt: 0,
    keepVideo: false,
    items: [
      {
        id: "1-1-audio-1",
        courseId: "1",
        chapterId: "1",
        materialId: "1",
        chapterTitle: "Chapter 1",
        title: "第1回",
        order: 0,
        kind: "audio",
        sourceUrl: "https://www.nnn.ed.nico/courses/1/chapters/1",
        selected: true,
        status: "pending",
        text: "",
        files: [],
        ...item,
      },
    ],
  };
}
const page = (text: string) =>
  new Response(`<main>${text}</main>`, {
    headers: { "Content-Type": "text/html" },
  });

it("keeps the full report page when an uncollected report was imported with its outline", async () => {
  vi.stubGlobal("fetch", async () => page("提出は2000字以内です。"));
  const imported = await importCollection(
    collection({
      id: "1-1-report-9",
      materialId: "9",
      kind: "report",
      title: "レポート",
      text: "章の概要",
      outline: "章の概要",
    }),
  );
  // The outline is readable in Library before anything is collected.
  expect((await db.notes.toArray()).map((n) => n.body)).toEqual(["章の概要"]);
  await runCollection(imported.id);
  expect((await db.archiveJobs.get(imported.id))?.message).toContain(
    "Collection complete",
  );
  const saved = (await db.courseArchives.get(imported.id))!;
  // Same substitution as Archive.tsx: the Library note replaces item text.
  const notes = await db.notes.toArray();
  const prompt = buildReportPrompt(
    {
      ...saved,
      items: saved.items.map((i) => ({
        ...i,
        text: notes.find((n) => n.id === i.noteId)?.body ?? i.text,
      })),
    },
    "1-1-report-9",
  );
  expect(prompt.missing).toEqual([]);
  expect(prompt.text).toContain("提出は2000字以内です。");
});

it("collects a handout that Study added before the others while a lecture waited for a resume", async () => {
  let handouts = ["a", "b"];
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/movies/"))
      return new Response(
        JSON.stringify({
          progress_status: "passed",
          permissions: { section_use: { active: true } },
          videos: [
            { files: { mp4: { url: "https://cdn.nnn.ed.nico/video.mp4" } } },
          ],
          references: [
            {
              content_urls: handouts.map(
                (h) => `https://www.nnn.ed.nico/${h}.html`,
              ),
            },
          ],
        }),
      );
    const handout = url.match(/\/([a-z])\.html$/)?.[1];
    return handout ? page(`Handout ${handout}`) : new Response("video");
  });
  await db.courseArchives.add(collection({}));
  state.speech = "";
  await runCollection("collection");
  const texts = async () =>
    (await db.courseArchives.get("collection"))!.items
      .filter((i) => i.kind === "document")
      .sort((a, b) => a.order - b.order)
      .map((i) => i.text);
  expect(await texts()).toEqual(["Handout a", "Handout b"]);
  handouts = ["c", "a", "b"];
  state.speech = "Transcript";
  await runCollection("collection");
  expect((await db.archiveJobs.get("collection"))?.message).toContain(
    "Collection complete",
  );
  expect(await texts()).toEqual(["Handout c", "Handout a", "Handout b"]);
  // The new text also reaches Library, and the earlier notes are untouched.
  const saved = (await db.courseArchives.get("collection"))!;
  for (const item of saved.items)
    expect((await db.notes.get(item.noteId!))?.body).toBe(item.text);
});

it("compares the handouts again when only they were left for a resume", async () => {
  let handouts = ["a", "b"],
    down = true;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/movies/"))
      return new Response(
        JSON.stringify({
          progress_status: "passed",
          permissions: { section_use: { active: true } },
          videos: [
            { files: { mp4: { url: "https://cdn.nnn.ed.nico/video.mp4" } } },
          ],
          references: [
            {
              content_urls: handouts.map(
                (h) => `https://www.nnn.ed.nico/${h}.html`,
              ),
            },
          ],
        }),
      );
    const handout = url.match(/\/([a-z])\.html$/)?.[1];
    if (handout === "b" && down) return new Response("", { status: 503 });
    return handout ? page(`Handout ${handout}`) : new Response("video");
  });
  await db.courseArchives.add(collection({}));
  state.speech = "Transcript";
  await runCollection("collection");
  const saved = async () => (await db.courseArchives.get("collection"))!.items;
  expect((await saved()).map((i) => i.status)).toEqual([
    "done",
    "done",
    "error",
  ]);
  const lecture = (await saved())[0];
  handouts = ["c", "a", "b"];
  down = false;
  await runCollection("collection");
  expect((await db.archiveJobs.get("collection"))?.message).toContain(
    "Collection complete",
  );
  const items = await saved();
  expect(
    items
      .filter((i) => i.kind === "document")
      .sort((a, b) => a.order - b.order)
      .map((i) => i.text),
  ).toEqual(["Handout c", "Handout a", "Handout b"]);
  // The transcript is reused as it was.
  expect(items.find((i) => i.kind === "audio")).toEqual(lecture);
});
