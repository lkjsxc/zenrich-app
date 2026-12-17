import Dexie, { type EntityTable } from "dexie";
import { z } from "zod";
import { db } from "../core/db";
import { CollectionPause, readStudy } from "../archive/source";

// This cache is disposable: authoritative records remain in Study and the
// user's workspace data remains in the main database and its backups.
export type StudyCourse = { id: string; title: string; group?: string };
export type SyncState = {
  id: "deadlines" | "courses";
  updatedAt: number;
  attemptedAt?: number;
  retryAt?: number;
  error: string;
};
export const studyCache = new Dexie("zenrich-study-cache") as Dexie & {
  courses: EntityTable<StudyCourse, "id">;
  status: EntityTable<SyncState, "id">;
};
studyCache.version(1).stores({ courses: "id,title", status: "id" });
const identifier = z
  .union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)])
  .transform(String);
const sourceCourse = z.object({
  id: identifier,
  title: z.string().min(1),
  subject_category_title: z.string().optional(),
  permissions: z
    .object({ section_use: z.object({ active: z.boolean() }).optional() })
    .optional(),
});
const genresSchema = z.object({
  genres: z.object({
    zen_univ: z
      .object({
        school_terms: z
          .array(z.object({ id: identifier, title: z.string().nullish() }))
          .default([]),
        completed_subjects_genre: z.unknown().optional(),
      })
      .optional(),
    advanced: z
      .object({ packages: z.array(z.object({ id: identifier })).default([]) })
      .optional(),
  }),
});
const termSchema = z.object({
  school_term: z.object({ title: z.string().nullish(), courses: z.array(sourceCourse) }),
});
const completedSchema = z.object({
  completed_subjects_genre: z.object({ courses: z.array(sourceCourse) }),
});
const packageSchema = z.object({
  package: z.object({
    title: z.string().nullish(),
    subject_categories: z.array(
      z.object({ title: z.string(), courses: z.array(sourceCourse) }),
    ),
  }),
});
const summarySchema = z.object({
  service: z.literal("zen_univ"),
  monthly_summaries: z
    .array(
      z.object({
        year: z.number().int().min(2000).max(2200),
        month: z.number().int().min(1).max(12),
      }),
    )
    .max(120),
});
const chapter = z.object({
  course_id: identifier,
  chapter_id: identifier,
  subject_category_title: z.string(),
  course_title: z.string(),
  chapter_title: z.string().min(1),
  exempted: z.boolean().optional(),
});
const assessment = z.object({
  course_id: identifier,
  assessment_test_id: identifier,
  subject_category_title: z.string(),
  course_title: z.string(),
  title: z.string().min(1),
  exempted: z.boolean().optional(),
});
const monthlySchema = z.object({
  service: z.literal("zen_univ"),
  year: z.number(),
  month: z.number(),
  deadline_groups: z.array(
    z.object({
      deadline: z.string(),
      chapters: z.array(chapter),
      assessment_tests: z.array(assessment).nullish(),
    }),
  ),
  completed_chapters: z.array(chapter),
  passed_assessment_tests: z.array(assessment).nullish(),
});
const api = "https://api.nnn.ed.nico";
async function getJson(path: string, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await readStudy(api + path, controller.signal);
    const text = await response.text();
    if (text.length > 10_000_000)
      throw new Error("Study returned an unexpectedly large response.");
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(
        "Study returned an unsupported response. Sign in and retry.",
      );
    }
    // The currently observed endpoints return complete arrays. Refuse to label
    // a partial response complete if Study introduces a pagination marker.
    if (data && typeof data === "object") {
      const obj = data as Record<string, unknown>;
      if (
        obj.has_more === true ||
        obj.next_page ||
        obj.next_cursor ||
        (obj.pagination &&
          typeof obj.pagination === "object" &&
          ((obj.pagination as Record<string, unknown>).has_more === true ||
            (obj.pagination as Record<string, unknown>).next_page))
      )
        throw new Error(
          "Study returned a paginated response that this version cannot fully read. Saved data was kept.",
        );
    }
    return data;
  } catch (e) {
    if (controller.signal.aborted && !signal.aborted)
      throw new Error(
        "Study took too long to respond. Retry when your connection is available.",
      );
    throw e;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

function courseName(title: string, category?: string) {
  const clean = title.trim(),
    area = category?.trim();
  return area && area !== clean ? `${area} · ${clean}` : clean;
}
function sourceDate(value: string): string {
  // Study deadlines are calendar dates in Japan. Zoned timestamps must be
  // converted to Tokyo first; taking their prefix shifts UTC deadlines.
  const match =
    /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      value,
    );
  const date = match?.[1];
  if (
    !date ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw new Error("Study returned an invalid deadline.");
  // A date alone or an unzoned local timestamp already denotes the Japanese
  // calendar date; never reinterpret it in the computer's time zone.
  if (!match?.[2]) {
    if (value !== date && !Number.isFinite(Date.parse(value + "+09:00")))
      throw new Error("Study returned an invalid deadline.");
    return date;
  }
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime()))
    throw new Error("Study returned an invalid deadline.");
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function cleanError(e: unknown) {
  return e instanceof z.ZodError
    ? "Study returned an unsupported data format. Saved data was kept."
    : e instanceof Error
      ? e.message
      : "Study could not be reached. Sign in and retry.";
}
export function hasStudyConnection() {
  return (
    typeof location !== "undefined" && location.protocol === "chrome-extension:"
  );
}

async function guardRetry(id: SyncState["id"]) {
  const state = await studyCache.status.get(id);
  if (state?.retryAt && state.retryAt > Date.now())
    throw new Error(
      `Study requested a pause until ${new Date(state.retryAt).toLocaleString()}.`,
    );
}
function pauseForRateLimit(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 250);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}
export async function refreshCourses(
  signal = new AbortController().signal,
  progress?: (text: string) => void,
) {
  await guardRetry("courses");
  try {
    // Unlike the public genres endpoint, this endpoint requires the active Study session.
    summarySchema.parse(
      await getJson("/v2/dashboard/report_progresses?service=zen_univ", signal),
    );
    const genres = genresSchema.parse(
      await getJson("/v3/material/genres", signal),
    ).genres;
    const terms = genres.zen_univ?.school_terms ?? [];
    const packageIds = genres.advanced?.packages.map((p) => p.id) ?? [];
    if (terms.length + packageIds.length > 200)
      throw new Error(
        "Study returned too many course groups; the catalogue was not replaced.",
      );
    const entries = new Map<string, StudyCourse>();
    const add = (c: z.infer<typeof sourceCourse>, category?: string, group?: string) => {
      if (c.permissions?.section_use?.active === false) return;
      const title = courseName(c.title, c.subject_category_title || category);
      if (title) {
        const previous = entries.get(c.id);
        entries.set(c.id, {
          id: c.id,
          title: title.slice(0, 500),
          group: previous?.group || group?.trim().slice(0, 200) || undefined,
        });
      }
    };
    for (const [n, term] of terms.entries()) {
      progress?.(
        `Reading Study courses ${n + 1}/${terms.length + packageIds.length}…`,
      );
      const result = termSchema.parse(
        await getJson(`/v3/material/genres/school_terms/${term.id}`, signal),
      );
      result.school_term.courses.forEach((c) =>
        add(c, undefined, result.school_term.title || term.title || undefined),
      );
    }
    if (genres.zen_univ?.completed_subjects_genre) {
      const result = completedSchema.parse(
        await getJson("/v3/schools/genres/completed_subjects_genre", signal),
      );
      result.completed_subjects_genre.courses.forEach((c) => add(c));
    }
    for (const [n, id] of packageIds.entries()) {
      await pauseForRateLimit(signal);
      progress?.(
        `Reading Study courses ${terms.length + n + 1}/${terms.length + packageIds.length}…`,
      );
      const result = packageSchema.parse(
        await getJson(`/v2/material/packages/${id}`, signal),
      );
      result.package.subject_categories.forEach((group) =>
        group.courses.forEach((c) => add(c, group.title, result.package.title || undefined)),
      );
    }
    if (!entries.size)
      throw new Error(
        "Study returned no accessible courses. Your saved course links are still available.",
      );
    const courses = [...entries.values()].sort((a, b) =>
      a.title.localeCompare(b.title, "ja"),
    );
    await studyCache.transaction(
      "rw",
      [studyCache.courses, studyCache.status],
      async () => {
        await studyCache.courses.clear();
        await studyCache.courses.bulkPut(courses);
        await studyCache.status.put({
          id: "courses",
          updatedAt: Date.now(),
          attemptedAt: Date.now(),
          error: "",
        });
      },
    );
    // Preserve checkpoints and user-chosen titles; replace only missing/numeric labels.
    await db.transaction("rw", db.studyRuns, async () => {
      const runs = await db.studyRuns.toArray();
      for (const run of runs) {
        const id = run.plan.course.split("/").pop() ?? "";
        const title = entries.get(id)?.title;
        if (
          title &&
          (!run.plan.courseTitle ||
            /^(?:(?:course\s*)?\d+|オンデマンド|ライブ映像)$/i.test(
              run.plan.courseTitle.trim(),
            ))
        )
          await db.studyRuns.update(run.id, {
            plan: { ...run.plan, courseTitle: title },
          });
      }
    });
    return courses;
  } catch (e) {
    if (!signal.aborted) {
      const previous = await studyCache.status.get("courses");
      await studyCache.status.put({
        id: "courses",
        updatedAt: previous?.updatedAt ?? 0,
        attemptedAt: Date.now(),
        retryAt: e instanceof CollectionPause ? e.resumeAt : 0,
        error: cleanError(e),
      });
    }
    throw e;
  }
}

export type StudyDeadline = {
  id: string;
  title: string;
  course: string;
  due: string;
  completed: boolean;
};
export function parseMonthlyDeadlines(input: unknown): StudyDeadline[] {
  const data = monthlySchema.parse(input),
    result: StudyDeadline[] = [];
  const addChapter = (
    c: z.infer<typeof chapter>,
    due: string,
    completed: boolean,
  ) =>
    result.push({
      id: `zenstudy:report:${c.course_id}:${c.chapter_id}`,
      title: c.chapter_title,
      course: courseName(c.course_title, c.subject_category_title).slice(
        0,
        200,
      ),
      due,
      completed: completed || !!c.exempted,
    });
  const addTest = (
    t: z.infer<typeof assessment>,
    due: string,
    completed: boolean,
  ) =>
    result.push({
      id: `zenstudy:test:${t.course_id}:${t.assessment_test_id}`,
      title: t.title,
      course: courseName(t.course_title, t.subject_category_title).slice(
        0,
        200,
      ),
      due,
      completed: completed || !!t.exempted,
    });
  for (const group of data.deadline_groups) {
    const due = sourceDate(group.deadline);
    group.chapters.forEach((c) => addChapter(c, due, false));
    group.assessment_tests?.forEach((t) => addTest(t, due, false));
  }
  // Completed items may have no due date in this response. Do not invent one.
  data.completed_chapters.forEach((c) => addChapter(c, "", true));
  data.passed_assessment_tests?.forEach((t) => addTest(t, "", true));
  return result;
}
export async function refreshDeadlines(signal = new AbortController().signal) {
  await guardRetry("deadlines");
  try {
    const summary = summarySchema.parse(
      await getJson("/v2/dashboard/report_progresses?service=zen_univ", signal),
    );
    const all: StudyDeadline[] = [];
    for (const item of summary.monthly_summaries) {
      const raw = await getJson(
        `/v2/dashboard/report_progresses/monthly/${item.year}/${item.month}?service=zen_univ`,
        signal,
      );
      const parsed = monthlySchema.parse(raw);
      if (parsed.year !== item.year || parsed.month !== item.month)
        throw new Error(
          "Study returned a mismatched month; saved deadlines were not changed.",
        );
      all.push(...parseMonthlyDeadlines(raw));
    }
    // Never remove tasks on a partial or changed upstream listing. Existing local
    // completion and archive state are kept, even when Study has no matching entry.
    await db.transaction("rw", db.tasks, async () => {
      for (const item of all) {
        const old = await db.tasks.get(item.id);
        if (!old && !item.due) continue;
        await db.tasks.put({
          ...(old ?? { id: item.id, createdAt: Date.now(), done: false }),
          title: item.title.slice(0, 300),
          course: item.course,
          due: item.due || old?.due || "",
          done: !!old?.done || item.completed,
        });
      }
    });
    await studyCache.status.put({
      id: "deadlines",
      updatedAt: Date.now(),
      attemptedAt: Date.now(),
      error: "",
    });
  } catch (e) {
    if (!signal.aborted) {
      const old = await studyCache.status.get("deadlines");
      await studyCache.status.put({
        id: "deadlines",
        updatedAt: old?.updatedAt ?? 0,
        attemptedAt: Date.now(),
        retryAt: e instanceof CollectionPause ? e.resumeAt : 0,
        error: cleanError(e),
      });
    }
    throw e;
  }
}
