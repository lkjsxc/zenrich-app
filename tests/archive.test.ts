import "fake-indexeddb/auto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  buildReportPrompt,
  splitPrompt,
  promptZip,
} from "../src/archive/prompt";
import { parseHls } from "../src/archive/hls";
import {
  discoverCourse,
  readStudy,
  CollectionPause,
  extractHtml,
  studyUrl,
} from "../src/archive/source";
import {
  type CourseArchive,
  type ArchiveItem,
  refreshArchive,
  safeSourceUrl,
} from "../src/archive/model";
import { unzipSync, strFromU8 } from "fflate";

const item = (
  id: string,
  order: number,
  kind: ArchiveItem["kind"] = "document",
): ArchiveItem => ({
  id,
  courseId: "1",
  chapterId: "2",
  materialId: id,
  chapterTitle: "Chapter 2",
  title: `Source ${id}`,
  order,
  kind,
  sourceUrl: "https://www.nnn.ed.nico/courses/1/chapters/2?token=DO-NOT-EXPORT",
  selected: true,
  status: "done",
  text: `本文 ${id}\n` + "日本語とEnglish。".repeat(2000),
  files: [],
});
const archive = (): CourseArchive => ({
  id: "test",
  courseId: "1",
  title: "A course",
  sourceUrl: "https://www.nnn.ed.nico/courses/1",
  chapters: [],
  items: [
    ...Array.from({ length: 12 }, (_, n) => item(String(n), n)),
    item("assignment", 100, "report"),
  ],
  createdAt: 0,
  updatedAt: 0,
  keepVideo: false,
});
afterEach(() => vi.unstubAllGlobals());
describe("complete report prompts", () => {
  it("preserves more than six sources and 16k characters, and splits losslessly", () => {
    const a = archive();
    const p = buildReportPrompt(a, "assignment");
    expect(p.sourceIds).toHaveLength(12);
    expect(p.text.length).toBeGreaterThan(16000);
    for (const i of a.items) expect(p.text).toContain(i.text);
    expect(p.parts.join("")).toBe(p.text);
    expect(p.parts.every((x) => x.length <= 50000)).toBe(true);
    expect(p.text).not.toContain("DO-NOT-EXPORT");
    const zip = unzipSync(promptZip(p));
    expect(strFromU8(zip["prompt-full.md"])).toBe(p.text);
    expect(
      Object.keys(zip)
        .filter((x) => x.startsWith("parts/"))
        .sort()
        .map((k) => strFromU8(zip[k]))
        .join(""),
    ).toBe(p.text);
  });
  it("keeps missing sources visible and respects explicit exclusions", () => {
    const a = archive();
    a.items[1].status = "error";
    a.items[1].text = "";
    a.items[1].error = "Locked";
    const p = buildReportPrompt(a, "assignment", ["3"]);
    expect(p.missing[0]).toContain("Locked");
    expect(p.sourceIds).not.toContain("3");
  });
  it("does not cut surrogate pairs or expose delivery URLs", () => {
    const s = "😀".repeat(20);
    expect(splitPrompt(s, 7).join("")).toBe(s);
    expect(splitPrompt(s, 7).some((x) => /[\uD800-\uDBFF]$/.test(x))).toBe(
      false,
    );
    expect(
      safeSourceUrl("https://cdn-private.nnn.ed.nico/file?signature=secret"),
    ).toBe("");
  });
});
describe("read-only course discovery", () => {
  it("reads all fifteen chapters in order and only includes completed videos plus available reports", async () => {
    const calls: string[] = [];
    let active = 0,
      max = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, options: RequestInit) => {
        calls.push(url);
        expect(options.method).toBe("GET");
        expect(options.credentials).toBe("include");
        active++;
        max = Math.max(max, active);
        await Promise.resolve();
        active--;
        const chapter = url.match(/chapters\/(\d+)/)?.[1];
        return new Response(
          JSON.stringify(
            chapter
              ? {
                  chapter: {
                    id: Number(chapter),
                    title: `Chapter ${chapter}`,
                    outline: "Report requirement",
                    sections: [
                      {
                        id: 1,
                        title: "Completed",
                        resource_type: "movie",
                        passed: true,
                        content_available: true,
                      },
                      {
                        id: 2,
                        title: "Unfinished",
                        resource_type: "movie",
                        passed: false,
                        content_available: true,
                      },
                      {
                        id: 3,
                        title: "Report",
                        resource_type: "report",
                        passed: false,
                        content_available: true,
                      },
                    ],
                  },
                }
              : {
                  course: {
                    title: "Course",
                    chapters: Array.from({ length: 15 }, (_, n) => ({
                      id: n + 1,
                      title: `Chapter ${n + 1}`,
                    })),
                  },
                },
          ),
        );
      }),
    );
    const a = await discoverCourse("1", new AbortController().signal, () => {});
    expect(a.chapters).toHaveLength(15);
    expect(a.items).toHaveLength(30);
    expect(max).toBe(1);
    expect(calls).toHaveLength(16);
    expect(a.items.some((i) => i.title === "Unfinished")).toBe(false);
    expect(a.items[1].text).toBe("Report requirement");
  });
  it("pauses on access and rate limits without retrying or changing identity headers", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response("", { status: 429, headers: { "Retry-After": "120" } }),
      );
    vi.stubGlobal("fetch", fetch);
    const before = Date.now();
    let error: unknown;
    try {
      await readStudy(
        "https://api.nnn.ed.nico/v2/material/courses/1",
        new AbortController().signal,
      );
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(CollectionPause);
    expect((error as CollectionPause).resumeAt).toBeGreaterThanOrEqual(
      before + 120000,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValue(new Response("", { status: 403 }));
    await expect(
      readStudy("https://api.nnn.ed.nico/", new AbortController().signal),
    ).rejects.toThrow("Sign in");
    expect(() => studyUrl("https://nnn.ed.nico.evil.test/")).toThrow();
    expect(() => studyUrl("http://127.0.0.1/")).toThrow();
  });
  it("extracts assignment wording without executing scripts or collecting filled answers", () => {
    vi.stubGlobal("DOMParser", new JSDOM().window.DOMParser);
    const h = extractHtml(
      '<main><h1>Assignment</h1><form><p>Explain this in 100 words.</p><textarea>PRIVATE ANSWER</textarea><button>Submit</button></form><script>secret()</script><img src="/materials/page.png"></main>',
      "https://www.nnn.ed.nico/courses/1",
    );
    expect(h.text).toContain("100 words");
    expect(h.text).not.toMatch(/PRIVATE|secret|Submit/);
    expect(h.assets).toEqual(["https://www.nnn.ed.nico/materials/page.png"]);
  });
});
describe("HLS downloads", () => {
  it("selects a smaller delivered variant and preserves segment order and initialization", () => {
    expect(
      parseHls(
        "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000\nhigh.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nlow.m3u8",
        "https://cdn-private.nnn.ed.nico/base/master.m3u8",
      ).variant,
    ).toContain("low.m3u8");
    expect(
      parseHls(
        '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:3,\none.m4s\n#EXTINF:3,\ntwo.m4s\n#EXT-X-ENDLIST',
        "https://cdn-private.nnn.ed.nico/base/p.m3u8",
      ).files.map((f) => f.url.split("/").pop()),
    ).toEqual(["init.mp4", "one.m4s", "two.m4s"]);
  });
  it("rejects encrypted and live playlists instead of trying to bypass them", () => {
    expect(() =>
      parseHls(
        '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\na.ts\n#EXT-X-ENDLIST',
        "https://cdn-private.nnn.ed.nico/a",
      ),
    ).toThrow("Encrypted");
    expect(() =>
      parseHls("#EXTM3U\na.ts", "https://cdn-private.nnn.ed.nico/a"),
    ).toThrow("Live");
  });
});

it("rejects implicit HLS ranges across different resources", () => {
  expect(() =>
    parseHls(
      "#EXTM3U\n#EXT-X-BYTERANGE:8@0\na.ts\n#EXT-X-BYTERANGE:8\nb.ts\n#EXT-X-ENDLIST",
      "https://cdn-private.nnn.ed.nico/index.m3u8",
    ),
  ).toThrow("Ambiguous");
});

it("uses the first saved item when multiple items share an ID", () => {
  const first = {
    ...item("lecture", 3),
    text: "First copy",
    files: ["first.pdf"],
    selected: false,
  };
  const previous = { ...archive(), items: [first, item("lecture", 4)] };
  const fresh = { ...item("lecture", 1), sourceUrl: "https://example.org/new" };
  const merged = refreshArchive({ ...archive(), items: [fresh] }, previous);
  expect(merged.items).toEqual([
    { ...first, order: fresh.order, sourceUrl: fresh.sourceUrl },
  ]);
  expect(merged.items[0].files).toBe(first.files);
});

it("keeps nested attachments of listed items and restored audio in saved order", () => {
  const listed = item("part-a-ref", 1);
  const direct = item("part-a-ref-a", 2);
  const audio = item("lecture", 3, "audio");
  const nested = item("part-a-ref-refnotes-a", 4);
  const duplicate = item(nested.id, 5);
  const child = item("lecture-aextra-ref", 6);
  const discovered = {
    ...archive(),
    chapters: [{ id: "2", title: "Chapter 2", order: 1 }],
    items: [listed, direct],
  };
  const previous = {
    ...archive(),
    items: [
      nested,
      item("part-a-ref-re", 7),
      child,
      item("gone", 8),
      item("gone-ref", 9),
      audio,
      { ...item("removed", 10, "audio"), chapterId: "3" },
      item("removed-a", 11),
      direct,
      duplicate,
    ],
  };
  const { items } = refreshArchive(discovered, previous);
  expect(items).toEqual([listed, direct, audio, nested, child, duplicate]);
  expect(items[0]).toBe(listed);
  expect(items[1]).not.toBe(direct);
  expect(items[2]).toBe(audio);
  expect(items[3]).toBe(nested);
  expect(items[4]).toBe(child);
  expect(items[5]).toBe(duplicate);
});

it("allows an empty parent ID before a leading attachment marker", () => {
  const parent = item("", 1);
  const child = item("-ref", 2);
  const { items } = refreshArchive(
    { ...archive(), items: [parent] },
    { ...archive(), items: [child, item("-A", 3)] },
  );
  expect(items).toEqual([parent, child]);
});

it("refreshes a course without losing completed text, files, or derived attachments", () => {
  const fixture = {
    id: "new",
    courseId: "1",
    title: "Updated course",
    sourceUrl: "https://www.nnn.ed.nico/courses/1",
    chapters: [],
    createdAt: 2,
    updatedAt: 2,
    keepVideo: false,
    items: [],
  } as import("../src/archive/model").CourseArchive;
  const item = {
    id: "1-1-audio-1",
    courseId: "1",
    chapterId: "1",
    materialId: "1",
    chapterTitle: "Chapter",
    title: "Lecture",
    order: 1,
    kind: "audio",
    sourceUrl: "https://www.nnn.ed.nico/courses/1",
    selected: true,
    status: "done",
    text: "Saved text",
    files: ["audio.wav"],
  } as const;
  const previous = {
    ...fixture,
    id: "old",
    createdAt: 1,
    items: [
      { ...item, files: [...item.files] },
      {
        ...item,
        id: item.id + "-ref0",
        kind: "document" as const,
        files: ["original.html"],
      },
    ],
  };
  fixture.items = [{ ...item, files: [], status: "pending", text: "" }];
  const merged = refreshArchive(fixture, previous);
  expect(merged.id).toBe("old");
  expect(merged.items).toHaveLength(2);
  expect(merged.items[0].text).toBe("Saved text");
  expect(merged.items[0].files).toEqual(["audio.wav"]);
});
