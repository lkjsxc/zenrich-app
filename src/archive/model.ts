import { z } from "zod";

export const archiveItemSchema = z.object({
  id: z.string().max(160),
  courseId: z.string().regex(/^\d+$/),
  chapterId: z.string().regex(/^\d+$/),
  materialId: z.string().max(160),
  chapterTitle: z.string().max(500),
  title: z.string().max(500),
  order: z.number().finite(),
  kind: z.enum(["audio", "document", "report"]),
  sourceUrl: z.string().max(2000),
  selected: z.boolean(),
  status: z.enum([
    "pending",
    "downloading",
    "transcribing",
    "extracting",
    "done",
    "missing",
    "error",
  ]),
  text: z.string(),
  noteId: z.string().optional(),
  outline: z.string().optional(),
  // Presentation hints for titles (`titles.ts`): a reference page's heading
  // and an attachment's file kind. IDs and order never depend on them.
  heading: z.string().max(200).optional(),
  format: z.string().max(20).optional(),
  warning: z.string().optional(),
  error: z.string().optional(),
  extractionVersion: z.number().int().positive().optional(),
  sourceIdentity: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  files: z.array(z.string()).default([]),
});
export type ArchiveItem = z.infer<typeof archiveItemSchema>;
export const courseArchiveSchema = z.object({
  id: z.string().max(160),
  courseId: z.string().regex(/^\d+$/),
  title: z.string().max(500),
  sourceUrl: z.string().max(2000),
  chapters: z.array(
    z.object({ id: z.string(), title: z.string(), order: z.number() }),
  ),
  items: z.array(archiveItemSchema).max(10000),
  createdAt: z.number(),
  updatedAt: z.number(),
  keepVideo: z.boolean(),
});
export type CourseArchive = z.infer<typeof courseArchiveSchema>;
export type ArchiveJob = {
  id: string;
  archiveId: string;
  ownerRunId?: string;
  courseId: string;
  status: "running" | "paused" | "done";
  itemId: string;
  stage: string;
  message: string;
  updatedAt: number;
  resumeAt?: number;
};
export type ReportPromptBundle = {
  reportId: string;
  sourceIds: string[];
  text: string;
  missing: string[];
  parts: string[];
};
export function safeSourceUrl(value: string): string {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password) return "";
    if (!/^(www\.)?nnn\.ed\.nico$/.test(u.hostname)) return "";
    if (!/^\/(?:contents\/)?courses\/\d+(?:\/|$)/.test(u.pathname)) return "";
    return u.origin + u.pathname;
  } catch {
    return "";
  }
}
export const archiveItemId = (
  course: string,
  chapter: string,
  material: string,
  kind: string,
) => `${course}-${chapter}-${kind}-${material}`;

/** Re-discovery keeps the existing archive identity, files and completed text. */
export function refreshArchive(
  discovered: CourseArchive,
  previous?: CourseArchive,
): CourseArchive {
  if (!previous || previous.courseId !== discovered.courseId) return discovered;
  const savedById = new Map<string, ArchiveItem>();
  for (const saved of previous.items)
    if (!savedById.has(saved.id)) savedById.set(saved.id, saved);
  const items = discovered.items.map((item) => {
    const saved = savedById.get(item.id);
    return saved
      ? {
          ...item,
          ...saved,
          ...(saved.status === "done"
            ? {}
            : {
                status: item.status,
                selected:
                  item.status === "missing"
                    ? false
                    : saved.status === "missing"
                      ? item.selected
                      : saved.selected,
                error: item.error,
                warning: item.warning,
              }),
          sourceUrl: item.sourceUrl,
          chapterTitle: item.chapterTitle,
          order: item.order,
        }
      : item;
  });
  // Study lists only watched lectures. One transcribed while it plays is not
  // watched yet; keep its finished text.
  const listed = new Set(items.map((i) => i.id));
  const chapters = new Set(discovered.chapters.map((c) => c.id));
  for (const item of previous.items)
    if (
      item.kind === "audio" &&
      item.status === "done" &&
      !listed.has(item.id) &&
      chapters.has(item.chapterId)
    )
      items.push(item);
  const parents = new Set(items.map((i) => i.id));
  for (const item of previous.items) {
    const { id } = item;
    if (parents.size === 0 || parents.has(id)) continue;
    // A parent ID may itself contain attachment markers.
    for (let at = id.indexOf("-"); at !== -1; at = id.indexOf("-", at + 1)) {
      if (
        (id.startsWith("-ref", at) || id.startsWith("-a", at)) &&
        parents.has(id.slice(0, at))
      ) {
        items.push(item);
        break;
      }
    }
  }
  return {
    ...discovered,
    id: previous.id,
    title: previous.title,
    createdAt: previous.createdAt,
    keepVideo: previous.keepVideo,
    items,
  };
}
