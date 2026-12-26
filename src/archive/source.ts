import {
  desktopRead,
  isPrivateCollector,
  mediaRangeError,
  privateText,
} from "./desktop-runtime";
import { INLINE_IMAGE, inlineImage } from "../core/document-formats";
import { readDocumentHtml } from "../core/document-html";
import { z } from "zod";
import {
  archiveItemId,
  safeSourceUrl,
  type ArchiveItem,
  type CourseArchive,
} from "./model";

const identifier = z
  .union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)])
  .transform(String);
const chapterSchema = z.object({
  id: identifier,
  title: z.string(),
  order: z.number().optional(),
});
const sectionSchema = z.object({
  id: identifier,
  title: z.string(),
  resource_type: z.string(),
  passed: z.boolean().optional(),
  content_available: z.boolean().optional(),
  content_url: z.string().optional(),
});
const courseSchema = z.object({
  course: z.object({
    title: z.string(),
    subject_category: z.object({ title: z.string() }).optional(),
    chapters: z.array(chapterSchema),
  }),
});
const detailsSchema = z.object({
  chapter: z.object({
    id: identifier,
    title: z.string(),
    outline: z.string().nullish(),
    sections: z.array(sectionSchema),
  }),
});
export class CollectionPause extends Error {
  constructor(
    message: string,
    public resumeAt = 0,
  ) {
    super(message);
  }
}
export function studyUrl(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    !(url.hostname === "nnn.ed.nico" || url.hostname.endsWith(".nnn.ed.nico"))
  )
    throw new Error(
      `This source is outside the supported ZEN Study hosts (${url.protocol === "https:" || url.protocol === "http:" ? url.origin : url.protocol}). Import the file manually.`,
    );
  return url;
}
export async function readStudy(
  url: string,
  signal: AbortSignal,
  range?: { start: number; length: number },
) {
  studyUrl(url);
  signal.throwIfAborted();
  const response = isPrivateCollector()
    ? await desktopRead(url, signal, range)
    : await fetch(url, {
        method: "GET",
        credentials: "include",
        signal,
        headers: range
          ? { Range: `bytes=${range.start}-${range.start + range.length - 1}` }
          : undefined,
        redirect: "follow",
        cache: "no-store",
      });
  studyUrl(response.url || url);
  if (
    isPrivateCollector() &&
    (!response.ok || (range && response.status !== 206))
  ) {
    await response.body?.cancel().catch(() => {});
  }
  if (response.status === 401 || response.status === 403)
    throw new CollectionPause(
      "Study refused access or your session expired. Sign in to Study, then choose Resume.",
    );
  if (response.status === 429) {
    const value = response.headers.get("retry-after") ?? "";
    const time = /^\d+$/.test(value)
      ? Date.now() + Number(value) * 1000
      : Date.parse(value);
    throw new CollectionPause(
      "Study asked to wait. Resume after the displayed time.",
      Number.isFinite(time) ? time : Date.now() + 60_000,
    );
  }
  if (response.status >= 500)
    throw new CollectionPause(
      `Study is temporarily unavailable (${response.status}). Resume later.`,
    );
  if (!response.ok)
    throw new Error(`Source could not be read (${response.status}).`);
  if (range && response.status !== 206) throw mediaRangeError();
  return response;
}
async function json(url: string, signal: AbortSignal) {
  const response = await readStudy(url, signal);
  const text = await response.text();
  if (text.length > 10_000_000)
    throw new Error("Study returned an unexpectedly large response.");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CollectionPause(
      "Study returned a sign-in page or an unsupported response. Open Study and sign in, then retry.",
    );
  }
}
const api = (course: string, path = "") =>
  `https://api.nnn.ed.nico/v2/material/courses/${course}${path}?revision=1`;
export function courseIdFrom(value: string) {
  if (/^\d+$/.test(value.trim())) return value.trim();
  const url = studyUrl(value.trim());
  const id = url.pathname.match(
    /^\/(?:contents\/)?courses\/(\d+)(?:\/|$)/,
  )?.[1];
  if (!id)
    throw new Error("Choose a course or paste its ZEN Study course link.");
  return id;
}
export async function discoverCourse(
  courseId: string,
  signal: AbortSignal,
  progress: (s: string) => void,
): Promise<CourseArchive> {
  if (!/^\d+$/.test(courseId)) throw new Error("Invalid course ID.");
  const { course } = courseSchema.parse(await json(api(courseId), signal));
  const chapters = course.chapters
    .map((c, n) => ({ ...c, order: c.order ?? n }))
    .sort((a, b) => a.order - b.order);
  const items: ArchiveItem[] = [];
  for (const [index, c] of chapters.entries()) {
    progress(`Reading chapter ${index + 1}/${chapters.length} · ${c.title}`);
    const { chapter } = detailsSchema.parse(
      await json(api(courseId, `/chapters/${c.id}`), signal),
    );
    // A report may be unsubmitted while every video in this chapter is already passed.
    const hasCompleted = chapter.sections.some(
      (s) => s.resource_type === "movie" && s.passed === true,
    );
    if (!hasCompleted) continue;
    for (const [n, s] of chapter.sections.entries()) {
      const kind =
        s.resource_type === "movie"
          ? "audio"
          : s.resource_type === "report"
            ? "report"
            : ["text", "document", "reference"].includes(s.resource_type)
              ? "document"
              : undefined;
      if (!kind || (kind === "audio" && !s.passed)) continue;
      const sourceUrl =
        (!isPrivateCollector() && safeSourceUrl(s.content_url ?? "")) ||
        `https://www.nnn.ed.nico/courses/${courseId}/chapters/${c.id}`;
      items.push({
        id: archiveItemId(courseId, c.id, s.id, kind),
        courseId,
        chapterId: c.id,
        materialId: s.id,
        chapterTitle: privateText(c.title),
        title: privateText(s.title),
        order: index * 10000 + n * 100,
        kind,
        sourceUrl,
        selected: s.content_available !== false,
        status: s.content_available === false ? "missing" : "pending",
        text: kind === "report" ? privateText(chapter.outline ?? "") : "",
        files: [],
        outline:
          kind === "report" ? privateText(chapter.outline ?? "") : undefined,
        ...(s.content_available === false
          ? { error: "This material is locked by Study." }
          : {}),
      });
    }
  }
  return {
    id: crypto.randomUUID(),
    courseId,
    title: privateText(
      course.subject_category?.title
        ? `${course.subject_category.title} · ${course.title}`
        : course.title,
    ),
    sourceUrl: `https://www.nnn.ed.nico/courses/${courseId}`,
    chapters: chapters.map((c) => ({ ...c, title: privateText(c.title) })),
    items,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    keepVideo: false,
  };
}
/**
 * A video's files and materials. Study must have marked it as watched, except
 * for the lecture that a Study run is playing at this moment (`playing`),
 * which Study has already opened to the student.
 */
export async function movieSources(
  item: ArchiveItem,
  signal: AbortSignal,
  playing = false,
) {
  const raw = await json(
    api(item.courseId, `/chapters/${item.chapterId}/movies/${item.materialId}`),
    signal,
  );
  const m = z
    .object({
      progress_status: z.string(),
      permissions: z.object({ section_use: z.object({ active: z.boolean() }) }),
      videos: z.array(
        z.object({
          files: z.object({
            mp4: z.object({ url: z.string() }).optional(),
            hls: z.object({ url: z.string() }).optional(),
          }),
        }),
      ),
      references: z
        .array(
          z.object({
            content_urls: z.array(z.string()),
            // Optional and unverified: used only to name the material.
            title: z.string().max(500).nullish(),
            name: z.string().max(500).nullish(),
          }),
        )
        .default([]),
    })
    .parse(raw);
  if (playing && !m.permissions.section_use.active)
    throw new Error("Study does not give access to this video.");
  if (
    !playing &&
    (!m.permissions.section_use.active || m.progress_status !== "passed")
  )
    throw new Error(
      "Study no longer marks this video as accessible and completed.",
    );
  return {
    videos: m.videos.map((v) => ({
      url: v.files.mp4?.url || v.files.hls?.url || "",
      hls: !v.files.mp4?.url,
    })),
    // Every URL of every reference is collected; a reference with several
    // files names each part.
    references: m.references.flatMap((r) => r.content_urls),
    referenceTitles: m.references.flatMap((r) => {
      const title = (r.title || r.name || "").replace(/\s+/g, " ").trim();
      return r.content_urls.map((_, part) =>
        title && r.content_urls.length > 1
          ? `${title} (part ${part + 1} of ${r.content_urls.length})`
          : title,
      );
    }),
  };
}
export function extractHtml(html: string, url: string) {
  return readDocumentHtml(html, url, (target) => {
    if (INLINE_IMAGE.test(target)) {
      if (target.length > 70 * 1024 * 1024)
        throw new Error(
          "The embedded image exceeds 50 MB. Import a smaller copy.",
        );
      return target;
    }
    return studyUrl(target).href;
  });
}

export async function readMaterial(url: string, signal: AbortSignal) {
  if (INLINE_IMAGE.test(url)) {
    if (url.length > 70 * 1024 * 1024)
      throw new Error("The embedded image exceeds 50 MB.");
    signal.throwIfAborted();
    const image = inlineImage(url);
    return new Response(image, { headers: { "Content-Type": image.type } });
  }
  return readStudy(url, signal);
}

/** Resolve by official section identity/order, including unpassed movies so we
 * never silently substitute an older completed lecture. */
export async function precedingLecture(
  materialUrl: string,
  signal: AbortSignal,
) {
  const match = materialUrl.match(
    /^\/courses\/(\d+)\/chapters\/(\d+)\/exercise\/(\d+)$/,
  );
  if (!match)
    throw new Error("Cannot identify this quiz's official material ID.");
  const [, courseId, chapterId, quizId] = match;
  const { chapter } = detailsSchema.parse(
    await json(api(courseId, `/chapters/${chapterId}`), signal),
  );
  if (chapter.id !== chapterId)
    throw new Error("Study returned a different chapter.");
  const positions = chapter.sections.flatMap((s, i) =>
    s.id === quizId && s.resource_type === "exercise" ? [i] : [],
  );
  if (positions.length !== 1)
    throw new Error("Cannot locate this quiz in the official chapter order.");
  const before = chapter.sections.slice(0, positions[0]);
  const index = before.map((s) => s.resource_type).lastIndexOf("movie");
  const movie = before[index];
  if (!movie)
    throw new Error(
      "No preceding lecture was found in this chapter. Nothing was sent to AI.",
    );
  if (movie.passed !== true || movie.content_available === false)
    throw new Error(
      "The preceding lecture is not marked accessible and watched by Study. Finish it before resuming.",
    );
  return lectureItem(courseId, chapter, movie, index);
}

function lectureItem(
  courseId: string,
  chapter: z.infer<typeof detailsSchema>["chapter"],
  movie: z.infer<typeof sectionSchema>,
  index: number,
): ArchiveItem {
  const chapterId = chapter.id;
  return {
    id: archiveItemId(courseId, chapterId, movie.id, "audio"),
    courseId,
    chapterId,
    materialId: movie.id,
    chapterTitle: chapter.title,
    title: movie.title,
    order: index * 100,
    kind: "audio",
    sourceUrl:
      safeSourceUrl(movie.content_url ?? "") ||
      `https://www.nnn.ed.nico/courses/${courseId}/chapters/${chapterId}/movie/${movie.id}`,
    selected: true,
    status: "pending",
    text: "",
    files: [],
  };
}

/** The lecture at this address, whether or not it was watched to its end. */
export async function lectureAt(materialUrl: string, signal: AbortSignal) {
  const match = materialUrl.match(
    /^\/courses\/(\d+)\/chapters\/(\d+)\/movie\/(\d+)$/,
  );
  if (!match) throw new Error("Cannot identify the lecture that is playing.");
  const [, courseId, chapterId, movieId] = match;
  const { chapter } = detailsSchema.parse(
    await json(api(courseId, `/chapters/${chapterId}`), signal),
  );
  const index = chapter.sections.findIndex(
    (s) => s.id === movieId && s.resource_type === "movie",
  );
  if (chapter.id !== chapterId || index < 0)
    throw new Error("Study does not list the lecture that is playing.");
  return lectureItem(courseId, chapter, chapter.sections[index], index);
}

/** Re-resolve material URLs in the private runtime instead of saving signed addresses. */
export async function desktopSectionSource(
  item: ArchiveItem,
  signal: AbortSignal,
) {
  const { chapter } = detailsSchema.parse(
    await json(api(item.courseId, `/chapters/${item.chapterId}`), signal),
  );
  if (
    chapter.id !== item.chapterId ||
    !chapter.sections.some(
      (s) => s.resource_type === "movie" && s.passed === true,
    )
  )
    throw new Error("This chapter no longer has a completed video.");
  const section = chapter.sections.find(
    (s) =>
      s.id === item.materialId &&
      (item.kind === "report"
        ? s.resource_type === "report"
        : ["text", "document", "reference"].includes(s.resource_type)),
  );
  if (!section || section.content_available === false)
    throw new Error("This material is no longer accessible.");
  return section.content_url
    ? studyUrl(section.content_url).href
    : `https://www.nnn.ed.nico/courses/${item.courseId}/chapters/${item.chapterId}`;
}
