import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { db, newNote } from "../src/core/db";
import type { ArchiveItem, CourseArchive } from "../src/archive/model";
import {
  documentHeading,
  materialCounts,
  materialKind,
  materialSummary,
  retitleMaterials,
} from "../src/archive/titles";
import { saveDiscoveredCourse } from "../src/archive/save";
import { movieSources } from "../src/archive/source";

const item = (
  id: string,
  title: string,
  extra: Partial<ArchiveItem> = {},
): ArchiveItem => ({
  id,
  courseId: "1",
  chapterId: "2",
  materialId: id,
  chapterTitle: "Chapter",
  title,
  order: 0,
  kind: id.includes("-ref") ? "document" : "audio",
  sourceUrl: "https://www.nnn.ed.nico/courses/1/chapters/2",
  selected: true,
  status: "done",
  text: "text",
  files: [],
  ...extra,
});
const archive = (items: ArchiveItem[]): CourseArchive => ({
  id: "archive",
  courseId: "1",
  title: "Course",
  sourceUrl: "https://www.nnn.ed.nico/courses/1",
  chapters: [{ id: "2", title: "Chapter", order: 0 }],
  items,
  createdAt: 0,
  updatedAt: 0,
  keepVideo: false,
});

beforeEach(async () => {
  vi.stubGlobal("DOMParser", new JSDOM().window.DOMParser);
  await Promise.all([db.notes.clear(), db.courseArchives.clear()]);
});
afterEach(() => vi.unstubAllGlobals());

describe("material titles", () => {
  it("gives every reference and attachment a distinct title instead of Materials 1", () => {
    const a = archive([
      item("L1", "01. Guidance"),
      item("L1-ref0", "01. Guidance · Materials 1"),
      ...["original.png", "original.png", "original.pdf", ""].map((file, n) =>
        item(
          `L1-ref0-a${n}`,
          `01. Guidance · Materials 1 · Page or attachment ${n + 1}`,
          {
            files: file ? [`folder/${file}`] : [],
          },
        ),
      ),
      item("L2", "02. Motion"),
      item("L2-ref0", "x"),
      item("L2-ref1", "x", { heading: "Problem sheet" }),
      item("L2-ref2", "x", { heading: "02. Motion" }),
    ]);
    retitleMaterials(a);
    const titles = a.items.map((i) => i.title);
    expect(new Set(titles).size).toBe(titles.length);
    expect(titles.some((t) => /Materials 1|Page or attachment/.test(t))).toBe(
      false,
    );
    expect(titles).toEqual([
      "01. Guidance",
      "01. Guidance · Lecture materials",
      "01. Guidance · Lecture materials · Image 1 of 4",
      "01. Guidance · Lecture materials · Image 2 of 4",
      "01. Guidance · Lecture materials · PDF 3 of 4",
      "01. Guidance · Lecture materials · Attachment 4 of 4",
      "02. Motion",
      "02. Motion · Lecture materials 1 of 3",
      "02. Motion · Problem sheet",
      "02. Motion · Lecture materials 3 of 3",
    ]);
    // Titles are presentation only: identities and order stay.
    expect(a.items.map((i) => i.id)).toEqual([
      "L1",
      "L1-ref0",
      "L1-ref0-a0",
      "L1-ref0-a1",
      "L1-ref0-a2",
      "L1-ref0-a3",
      "L2",
      "L2-ref0",
      "L2-ref1",
      "L2-ref2",
    ]);
    expect(retitleMaterials(a)).toEqual([]);
  });

  it("recounts duplicate siblings by exact parent and type on each save", () => {
    const a = archive([
      item("L-ref01-a0", "old", { noteId: "nested" }),
      item("L-ref01", "L", { noteId: "ref" }),
      item("L-ref0", "L"),
      item("L-ref0", "L"),
      item("L-a0", "L"),
      item("l-ref0", "l"),
      item("L-Ref2", "unchanged"),
    ]);
    expect(retitleMaterials(a).map((change) => change.noteId)).toEqual([
      "ref",
      "nested",
    ]);
    expect(a.items.map((i) => i.title)).toEqual([
      "L · Lecture materials 2 of 3 · Attachment",
      "L · Lecture materials 2 of 3",
      "L · Lecture materials 1 of 3",
      "L · Lecture materials 1 of 3",
      "L · Attachment",
      "l · Lecture materials",
      "unchanged",
    ]);

    a.items.push(item("L-ref01-a1", "old"));
    expect(retitleMaterials(a)).toEqual([
      {
        noteId: "nested",
        from: "L · Lecture materials 2 of 3 · Attachment",
        to: "L · Lecture materials 2 of 3 · Attachment 1 of 2",
      },
    ]);
  });

  it("names nested attachments under their parent and reads kinds from formats and addresses", () => {
    const a = archive([
      item("L", "Lecture"),
      item("L-ref0", "", { heading: "Slides deck" }),
      item("L-ref0-a0", "", { format: "pptx" }),
      item("L-ref0-a0-a0", "", {
        sourceUrl: "https://cdn.example/a/b.JPG?x=1",
      }),
    ]);
    retitleMaterials(a);
    expect(a.items.map((i) => i.title).slice(1)).toEqual([
      "Lecture · Slides deck",
      "Lecture · Slides deck · Slides",
      "Lecture · Slides deck · Slides · Image",
    ]);
    expect(materialKind("data:image/png;base64,AA")).toBe("Image");
    expect(materialKind("folder/original.xlsx")).toBe("Spreadsheet");
    expect(materialKind("https://www.nnn.ed.nico/courses/1/chapters/2")).toBe(
      "",
    );
  });

  it("reads the first meaningful heading and skips template placeholders", () => {
    expect(
      documentHeading(
        "<title>{{SUBJECT}}</title><h1>{{TITLE}}</h1><h2>Week 3 reading</h2>",
      ),
    ).toBe("Week 3 reading");
    expect(documentHeading("<title>{{SUBJECT}}</title><p>Body</p>")).toBe("");
  });

  it("renames derived Library note titles on re-discovery but keeps the student's own title", async () => {
    const previous = archive([
      item("L", "01. Guidance"),
      item("L-ref0", "01. Guidance · Materials 1", { noteId: "n0" }),
      item("L-ref0-a0", "01. Guidance · Materials 1 · Page or attachment 1", {
        noteId: "n1",
        files: ["f/original.png"],
      }),
      item("L-ref0-a1", "01. Guidance · Materials 1 · Page or attachment 2", {
        noteId: "n2",
        files: ["f/original.png"],
      }),
    ]);
    await db.courseArchives.put(previous);
    await db.notes.bulkPut([
      newNote({ id: "n0", title: "01. Guidance · Materials 1", body: "a" }),
      newNote({
        id: "n1",
        title: "01. Guidance · Materials 1 · Page or attachment 1",
        body: "b",
      }),
      newNote({ id: "n2", title: "My renamed figure", body: "edited body" }),
    ]);
    const discovered = archive([
      item("L", "01. Guidance", { status: "pending" }),
    ]);
    discovered.id = "fresh";
    const saved = await saveDiscoveredCourse(discovered);
    expect(saved.id).toBe("archive");
    expect(saved.items.map((i) => i.title)).toEqual([
      "01. Guidance",
      "01. Guidance · Lecture materials",
      "01. Guidance · Lecture materials · Image 1 of 2",
      "01. Guidance · Lecture materials · Image 2 of 2",
    ]);
    const notes = await db.notes.bulkGet(["n0", "n1", "n2"]);
    expect(notes.map((n) => n?.title)).toEqual([
      "01. Guidance · Lecture materials",
      "01. Guidance · Lecture materials · Image 1 of 2",
      "My renamed figure",
    ]);
    expect(notes[2]?.body).toBe("edited body");
  });
});

describe("material counts", () => {
  it("counts every saved, failed and pending material under a lecture", () => {
    const items = [
      item("L", "Lecture"),
      item("L-ref0", "r"),
      ...Array.from({ length: 8 }, (_, n) =>
        item(`L-ref0-a${n}`, "a", {
          status: n < 5 ? "done" : n < 7 ? "error" : "pending",
        }),
      ),
      item("Other-ref0", "other"),
    ];
    const counts = materialCounts(items, "L");
    expect(counts).toEqual({ total: 9, saved: 6, failed: 2, waiting: 1 });
    expect(materialSummary(counts)).toBe(
      "Lecture materials: 6 of 9 saved · 2 failed · 1 not yet collected",
    );
    expect(
      materialSummary(
        materialCounts(
          items.map((i) => ({ ...i, status: "done" as const })),
          "L",
        ),
      ),
    ).toBe("Lecture materials: 9 of 9 saved");
    expect(materialSummary(materialCounts(items, "none"))).toBe("");
  });
});

describe("reference discovery", () => {
  it("keeps every URL of every reference and carries optional reference titles", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            progress_status: "passed",
            permissions: { section_use: { active: true } },
            videos: [],
            references: [
              { content_urls: ["https://www.nnn.ed.nico/a"] },
              {
                title: "Worksheet",
                content_urls: [
                  "https://www.nnn.ed.nico/b",
                  "https://www.nnn.ed.nico/c",
                ],
              },
              { name: "Answers", content_urls: ["https://www.nnn.ed.nico/d"] },
            ],
          }),
        ),
    );
    const sources = await movieSources(
      item("1-2-audio-3", "Lecture"),
      new AbortController().signal,
    );
    expect(sources.references).toEqual([
      "https://www.nnn.ed.nico/a",
      "https://www.nnn.ed.nico/b",
      "https://www.nnn.ed.nico/c",
      "https://www.nnn.ed.nico/d",
    ]);
    expect(sources.referenceTitles).toEqual([
      "",
      "Worksheet (part 1 of 2)",
      "Worksheet (part 2 of 2)",
      "Answers",
    ]);
  });
});
