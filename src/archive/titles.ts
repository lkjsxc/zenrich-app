import { db } from "../core/db";
import type { ArchiveItem, CourseArchive } from "./model";

/**
 * Collected references and their attachments are named from their place in
 * the lecture, not from a bare index: a lecture with one handout used to show
 * "Materials 1" everywhere, which read as if only one file had been fetched.
 * Titles are presentation only; IDs, order and material IDs never change.
 */
export type TitleChange = { noteId: string; from: string; to: string };

const REFERENCE = /^(.*)-ref(\d+)$/;
const ATTACHMENT = /^(.*)-a(\d+)$/;
const KINDS: [RegExp, string][] = [
  [/^(png|jpe?g|webp|bmp|gif|svg|image)$/, "Image"],
  [/^pdf$/, "PDF"],
  [/^(pptx?|odp|key|slides)$/, "Slides"],
  [/^(xlsx?|ods|csv|tsv|spreadsheet)$/, "Spreadsheet"],
  [/^(html?|xhtml|page)$/, "Page"],
  [/^(docx?|odt|txt|md|markdown|rtf|document)$/, "Document"],
];

/** "Image", "PDF", … from a file extension, MIME subtype or saved file name. */
export function materialKind(value: string | undefined) {
  if (!value) return "";
  let key = value.toLowerCase();
  const data = key.match(/^data:image\//);
  if (data) return "Image";
  try {
    key = new URL(key).pathname;
  } catch {
    /* A bare extension or file name. */
  }
  key = key.split(/[?#]/)[0].split("/").pop()!.split(".").pop()!;
  return KINDS.find(([pattern]) => pattern.test(key))?.[1] ?? "";
}

/** A short file-type key ("png", "pdf", "image") from a source address. */
export function fileFormat(url: string) {
  if (/^data:image\//i.test(url)) return "image";
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    /* Keep the raw value. */
  }
  const name = path.split("/").pop() ?? "";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : undefined;
}

/** The first meaningful heading of a collected page; template placeholders such as `{{SUBJECT}}` are ignored. */
export function documentHeading(html: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const candidates = [
    ...doc.querySelectorAll("h1, h2, h3"),
    ...doc.querySelectorAll("title"),
  ];
  for (const node of candidates) {
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text && !/\{\{|\}\}|\$\{|<%/.test(text) && text.length >= 2)
      return text.slice(0, 120);
  }
  return "";
}

function countSibling(
  counts: Map<string, number>,
  match: RegExpMatchArray | null,
) {
  if (match) counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
}

const position = (index: number, count: number) =>
  count > 1 ? ` ${index + 1} of ${count}` : "";

/** Recompute reference and attachment titles in place; returns changed Library note titles. */
export function retitleMaterials(archive: CourseArchive): TitleChange[] {
  const changes: TitleChange[] = [];
  const byId = new Map<string, ArchiveItem>();
  const referenceCounts = new Map<string, number>();
  const attachmentCounts = new Map<string, number>();
  for (const item of archive.items) {
    byId.set(item.id, item);
    countSibling(referenceCounts, item.id.match(REFERENCE));
    countSibling(attachmentCounts, item.id.match(ATTACHMENT));
  }
  // Parents first: their IDs are prefixes of their children's.
  const ordered = [...archive.items].sort((a, b) => a.id.length - b.id.length);
  for (const item of ordered) {
    let title = item.title;
    const reference = item.id.match(REFERENCE);
    const attachment = item.id.match(ATTACHMENT);
    if (reference) {
      const lecture = byId.get(reference[1]);
      const count = referenceCounts.get(reference[1])!;
      const prefix = lecture?.title ?? item.title.split(" · ")[0];
      // A heading that only repeats the lecture name says nothing new.
      const heading =
        item.heading && !prefix.includes(item.heading) ? item.heading : "";
      const label =
        heading || `Lecture materials${position(+reference[2], count)}`;
      title = `${prefix} · ${label}`;
    } else if (attachment) {
      const parent = byId.get(attachment[1]);
      const count = attachmentCounts.get(attachment[1])!;
      const kind =
        materialKind(item.format) ||
        materialKind(item.files[0]) ||
        materialKind(item.sourceUrl) ||
        "Attachment";
      title = `${parent?.title ?? item.title.split(" · ")[0]} · ${kind}${position(+attachment[2], count)}`;
    } else continue;
    title = title.slice(0, 500);
    if (title === item.title) continue;
    if (item.noteId)
      changes.push({ noteId: item.noteId, from: item.title, to: title });
    item.title = title;
  }
  return changes;
}

/** Follow a renamed material in Library only while its note still has the derived title. */
export async function syncNoteTitles(changes: TitleChange[]) {
  if (!changes.length) return;
  await db.transaction("rw", db.notes, async () => {
    for (const change of changes) {
      const note = await db.notes.get(change.noteId);
      if (note && note.title === change.from.slice(0, 300))
        await db.notes.update(note.id, { title: change.to.slice(0, 300) });
    }
  });
}

export type MaterialCounts = {
  total: number;
  saved: number;
  failed: number;
  waiting: number;
};
/** Every collected reference and attachment under a lecture (or reference). */
export function materialCounts(
  items: ArchiveItem[],
  root: string,
): MaterialCounts {
  const below = items.filter(
    (i) => i.id.startsWith(root + "-ref") || i.id.startsWith(root + "-a"),
  );
  const saved = below.filter((i) => i.status === "done").length;
  const failed = below.filter((i) =>
    ["error", "missing"].includes(i.status),
  ).length;
  return {
    total: below.length,
    saved,
    failed,
    waiting: below.length - saved - failed,
  };
}
export function materialSummary(counts: MaterialCounts) {
  if (!counts.total) return "";
  const parts = [`Lecture materials: ${counts.saved} of ${counts.total} saved`];
  if (counts.failed) parts.push(`${counts.failed} failed`);
  if (counts.waiting) parts.push(`${counts.waiting} not yet collected`);
  return parts.join(" · ");
}
