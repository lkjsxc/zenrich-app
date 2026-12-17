import "fake-indexeddb/auto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { db } from "../src/core/db";
import { newRun } from "../src/study/model";
import {
  parseMonthlyDeadlines,
  refreshCourses,
  refreshDeadlines,
  studyCache,
} from "../src/study/catalog";

const chapter = {
  course_id: 1,
  chapter_id: 2,
  subject_category_title: "文化人類学",
  course_title: "オンデマンド",
  chapter_title: "第1章",
  exempted: false,
};
const month = (due = "2026-10-29T23:59:59+09:00") => ({
  service: "zen_univ",
  year: 2026,
  month: 10,
  deadline_groups: [
    { deadline: due, chapters: [chapter], assessment_tests: null },
  ],
  completed_chapters: [],
  passed_assessment_tests: null,
});
const summary = {
  service: "zen_univ",
  monthly_summaries: [{ year: 2026, month: 10 }],
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
beforeEach(async () => {
  await db.tasks.clear();
  await db.studyRuns.clear();
  await studyCache.courses.clear();
  await studyCache.status.clear();
});
afterEach(() => vi.unstubAllGlobals());
describe("Study catalogue and deadlines", () => {
  it("reads dates in Japan time without shifting the calendar day", () => {
    expect(parseMonthlyDeadlines(month())[0]).toMatchObject({
      id: "zenstudy:report:1:2",
      title: "第1章",
      course: "文化人類学 · オンデマンド",
      due: "2026-10-29",
    });
    expect(parseMonthlyDeadlines(month("2026-10-28T15:00:00Z"))[0].due).toBe(
      "2026-10-29",
    );
    expect(
      parseMonthlyDeadlines(month("2026-10-29T01:00:00+02:00"))[0].due,
    ).toBe("2026-10-29");
    expect(parseMonthlyDeadlines(month("2026-10-29"))[0].due).toBe(
      "2026-10-29",
    );
    expect(parseMonthlyDeadlines(month("2026-10-29T23:59:00"))[0].due).toBe(
      "2026-10-29",
    );
    expect(() =>
      parseMonthlyDeadlines(month("2026-02-30T00:00:00Z")),
    ).toThrow();
    expect(() => parseMonthlyDeadlines(month("invalid"))).toThrow();
  });
  it("updates deadlines by official identity while preserving local completion and archive state", async () => {
    let payload = month();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        json(url.includes("/monthly/") ? payload : summary),
      ),
    );
    await refreshDeadlines();
    await db.tasks.update("zenstudy:report:1:2", {
      done: true,
      archivedAt: 123,
    });
    payload = month("2026-11-05T23:59:59+09:00");
    await refreshDeadlines();
    expect(await db.tasks.count()).toBe(1);
    expect(await db.tasks.get("zenstudy:report:1:2")).toMatchObject({
      due: "2026-11-05",
      done: true,
      archivedAt: 123,
    });
  });
  it("keeps prior data and last success when a later month fails", async () => {
    const fetcher = vi.fn(async (url: string) =>
      json(url.includes("/monthly/") ? month() : summary),
    );
    vi.stubGlobal("fetch", fetcher);
    await refreshDeadlines();
    const last = await studyCache.status.get("deadlines");
    fetcher.mockImplementation(async (url: string) =>
      url.includes("/monthly/") ? json({ error: "login" }, 401) : json(summary),
    );
    await expect(refreshDeadlines()).rejects.toThrow();
    expect(await db.tasks.get("zenstudy:report:1:2")).toMatchObject({
      due: "2026-10-29",
    });
    expect(await studyCache.status.get("deadlines")).toMatchObject({
      updatedAt: last?.updatedAt,
      error: expect.any(String),
    });
  });
  it("marks an existing completed chapter done without inventing a deadline", async () => {
    const fetcher = vi.fn(async (url: string) =>
      json(url.includes("/monthly/") ? month() : summary),
    );
    vi.stubGlobal("fetch", fetcher);
    await refreshDeadlines();
    fetcher.mockImplementation(async (url: string) =>
      json(
        url.includes("/monthly/")
          ? { ...month(), deadline_groups: [], completed_chapters: [chapter] }
          : summary,
      ),
    );
    await refreshDeadlines();
    expect(await db.tasks.get("zenstudy:report:1:2")).toMatchObject({
      due: "2026-10-29",
      done: true,
    });
  });
  it("fetches every course group and fills missing saved run names", async () => {
    const run = newRun({
      course: "/courses/1",
      chapters: [{ path: "/courses/1/chapters/2", title: "Chapter" }],
      originChapter: "/courses/1/chapters/2",
      start: 0,
      scope: "chapter",
      quizzes: false,
    });
    await db.studyRuns.put(run);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("report_progresses?")) return json(summary);
        if (url.endsWith("/v3/material/genres"))
          return json({
            genres: {
              zen_univ: {
                school_terms: [{ id: 10, title: "2026年度後期" }],
                completed_subjects_genre: {},
              },
              advanced: { packages: [{ id: 3 }] },
            },
          });
        if (url.includes("school_terms"))
          return json({
            school_term: {
              courses: [
                {
                  id: 1,
                  title: "オンデマンド",
                  subject_category_title: "文化人類学",
                },
              ],
            },
          });
        if (url.includes("completed_subjects"))
          return json({
            completed_subjects_genre: {
              courses: [{ id: 4, title: "過去の科目" }],
            },
          });
        if (url.includes("packages/3"))
          return json({
            package: {
              title: "課外授業",
              subject_categories: [
                {
                  title: "Programming",
                  courses: [
                    {
                      id: 5,
                      title: "Python",
                      permissions: { section_use: { active: true } },
                    },
                    {
                      id: 6,
                      title: "Locked",
                      permissions: { section_use: { active: false } },
                    },
                  ],
                },
              ],
            },
          });
        throw new Error(url);
      }),
    );
    const courses = await refreshCourses();
    expect(courses.map((c) => c.id).sort()).toEqual(["1", "4", "5"]);
    expect(courses.find((c) => c.id === "1")?.group).toBe("2026年度後期");
    expect(courses.find((c) => c.id === "5")?.group).toBe("課外授業");
    expect((await db.studyRuns.get(run.id))?.plan.courseTitle).toBe(
      "文化人類学 · オンデマンド",
    );
  });
  it("retains a cached catalogue when Study changes to an unsupported paginated format", async () => {
    await studyCache.courses.put({ id: "9", title: "Saved" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        json(
          url.includes("report_progresses?")
            ? summary
            : { genres: {}, next_page: 2 },
        ),
      ),
    );
    await expect(refreshCourses()).rejects.toThrow(/paginated/);
    expect(await studyCache.courses.toArray()).toEqual([
      { id: "9", title: "Saved" },
    ]);
  });
  it("does not commit the first month if a later month cannot be read", async () => {
    await db.tasks.add({
      id: "personal",
      title: "Keep",
      course: "",
      due: "2026-12-01",
      done: false,
      createdAt: 1,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/monthly/2026/10")) return json(month());
        if (url.includes("/monthly/2026/11"))
          return json({ error: "offline" }, 503);
        return json({
          service: "zen_univ",
          monthly_summaries: [
            { year: 2026, month: 10 },
            { year: 2026, month: 11 },
          ],
        });
      }),
    );
    await expect(refreshDeadlines()).rejects.toThrow();
    expect(await db.tasks.toArray()).toEqual([
      expect.objectContaining({ id: "personal" }),
    ]);
  });
  it("honors a server retry-after and does not issue another request early", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("", { status: 429, headers: { "retry-after": "120" } }),
    );
    vi.stubGlobal("fetch", fetcher);
    await expect(refreshDeadlines()).rejects.toThrow();
    expect((await studyCache.status.get("deadlines"))?.retryAt).toBeGreaterThan(
      Date.now() + 100_000,
    );
    await expect(refreshDeadlines()).rejects.toThrow(/requested a pause/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
