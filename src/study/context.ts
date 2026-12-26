import { db, getSettings } from "../core/db";
import { lectureAt, movieSources, precedingLecture } from "../archive/source";
import { runCollection } from "../archive/runner";
import {
  documentSourceIdentity,
  refreshDocumentExtraction,
} from "../archive/documents";
import type { ArchiveItem, CourseArchive } from "../archive/model";
import { privateText } from "../archive/desktop-runtime";
import { retitleMaterials, syncNoteTitles } from "../archive/titles";
import type { Quiz } from "../ai/study";
import type { RunRecord, StudyContext } from "./model";
import { fitQuizNotes } from "./excerpts";
import { IMAGE_EXTENSION } from "../core/document-formats";

export async function contextFingerprint(text: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}
/**
 * Desktop app: the private collector prepared this quiz's context and saved
 * it on the run (the exact request text). Check it still belongs to this
 * question and fits every connection before anything is sent.
 */
export async function preparedQuizNotes(
  context: StudyContext | undefined,
  quiz: Quiz,
  budgets: number[],
) {
  if (context?.status !== "ready" || !context.prompt)
    throw new Error(
      context?.error ||
        "The lecture text was not prepared. Nothing was sent; resume to try again.",
    );
  if ((await contextFingerprint(context.prompt)) !== context.fingerprint)
    throw new Error("The prepared lecture text changed. Nothing was sent.");
  const saved = JSON.parse(context.prompt) as {
    quiz?: unknown;
    notes?: unknown;
  };
  if (
    typeof saved.notes !== "string" ||
    JSON.stringify(saved.quiz) !== JSON.stringify(quiz)
  )
    throw new Error(
      "The prepared lecture text belongs to another question. Nothing was sent.",
    );
  return fitQuizNotes(quiz, saved.notes, budgets);
}

/**
 * Collect one lecture and its attached materials into the course's
 * collection, reusing finished text. The caller holds the collection lock.
 */
async function collectLecture(
  record: RunRecord,
  lecture: ArchiveItem,
  signal: AbortSignal,
  progress: (message: string) => Promise<void>,
  playing = false,
): Promise<ArchiveItem[]> {
  if (
    `/courses/${lecture.courseId}` !== record.plan.course ||
    `/courses/${lecture.courseId}/chapters/${lecture.chapterId}` !==
      record.checkpoint.chapter
  )
    throw new Error(
      "The lecture does not belong to this run's course and chapter.",
    );
  // Recheck access/completion and the current reference list even when text is cached.
  const media = await movieSources(lecture, signal, playing);
  const archives = await db.courseArchives
    .where("courseId")
    .equals(lecture.courseId)
    .toArray();
  archives.sort((a, b) => b.updatedAt - a.updatedAt);
  let archive: CourseArchive = archives.find((a) =>
    a.items.some((i) => i.id === lecture.id && i.status === "done"),
  ) ??
    archives.find((a) => a.items.some((i) => i.id === lecture.id)) ??
    archives[0] ?? {
      id: crypto.randomUUID(),
      courseId: lecture.courseId,
      title: record.plan.courseTitle ?? lecture.chapterTitle,
      sourceUrl: `https://www.nnn.ed.nico${record.plan.course}`,
      chapters: record.plan.chapters.map((chapter, order) => ({
        id: chapter.path.split("/").pop()!,
        title: chapter.title,
        order,
      })),
      items: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      keepVideo: false,
    };
  if (!archive.chapters.some((chapter) => chapter.id === lecture.chapterId))
    archive.chapters.push({
      id: lecture.chapterId,
      title: lecture.chapterTitle,
      order: archive.chapters.length,
    });
  lecture.order +=
    archive.chapters.findIndex((chapter) => chapter.id === lecture.chapterId) *
    10000;
  if (!archive.items.some((i) => i.id === lecture.id))
    archive.items.push(lecture);
  const roots = [lecture.id];
  for (const [index, url] of media.references.entries()) {
    const id = `${lecture.id}-ref${index}`;
    roots.push(id);
    const old = archive.items.find((i) => i.id === id);
    const sourceUrl = url.split("?")[0];
    const sourceIdentity = await documentSourceIdentity(url);
    const heading = privateText(media.referenceTitles[index] ?? "").slice(
      0,
      200,
    );
    // A changed attachment at the same index must not reuse the old extracted text.
    // Backups and the private collector may blank or shorten sourceUrl, so
    // compare the identity, which covers the whole address.
    if (old && old.sourceIdentity !== sourceIdentity) {
      archive.items = archive.items.filter(
        (i) => i.id !== id && !i.id.startsWith(id + "-a"),
      );
    }
    if (!archive.items.some((i) => i.id === id))
      archive.items.push({
        ...lecture,
        id,
        materialId: `${lecture.materialId}-ref${index}`,
        kind: "document",
        // Final titles come from retitleMaterials below.
        title: `${lecture.title} · Lecture materials`,
        ...(heading ? { heading } : {}),
        sourceUrl,
        sourceIdentity,
        order:
          archive.items.find((i) => i.id === lecture.id)!.order + index + 1,
        files: [],
        ...(old ? { noteId: crypto.randomUUID() } : {}),
      });
  }
  const included = (item: ArchiveItem) =>
    roots.some((id) => item.id === id || item.id.startsWith(id + "-a"));
  refreshDocumentExtraction(archive, included);
  if (archive.items.length > 10000)
    throw new Error(
      "The collection exceeds 10,000 sources. Review it before resuming.",
    );
  const renamed = retitleMaterials(archive);
  archive.updatedAt = Date.now();
  await db.courseArchives.put(archive);
  await syncNoteTitles(renamed);
  if (archive.items.some((i) => included(i) && i.status !== "done")) {
    // Use each exact root, not the lecture prefix: obsolete references are excluded.
    await runCollection(archive.id, {
      itemIds: roots,
      ownerRunId: record.id,
      signal,
      progress,
      locked: true,
      ...(playing ? { playing: lecture.id } : {}),
    });
    archive = (await db.courseArchives.get(archive.id))!;
    const job = await db.archiveJobs.get(archive.id);
    if (job?.status === "paused" && !signal.aborted)
      throw new Error(
        job.message +
          (job.resumeAt
            ? ` Resume after ${new Date(job.resumeAt).toLocaleString()}.`
            : ""),
      );
  }
  signal.throwIfAborted();
  return archive.items.filter(included).sort((a, b) => a.order - b.order);
}

/**
 * While a run plays a lecture: collect and transcribe it, so that the quiz
 * after it finds the text ready. This reads Study and writes Library only; it
 * never touches the player, the run or its progress on Study.
 */
export async function collectPlayingLecture(
  record: RunRecord,
  movie: string,
  signal: AbortSignal,
  progress: (message: string) => Promise<void>,
) {
  await navigator.locks.request(
    "zenrich-collection",
    { ifAvailable: true },
    async (lock) => {
      if (!lock) throw new Error("Another collection is running.");
      signal.throwIfAborted();
      const lecture = await lectureAt(movie, signal);
      // One the student left out of the collection waits until a quiz needs it.
      const excluded = await db.courseArchives
        .where("courseId")
        .equals(lecture.courseId)
        .filter((a) => a.items.some((i) => i.id === lecture.id && !i.selected))
        .count();
      if (excluded) return;
      const items = await collectLecture(
        record,
        lecture,
        signal,
        progress,
        true,
      );
      const failed = items.find(
        (i) => i.status !== "done" && !wordlessPicture(i),
      );
      if (failed) throw new Error(failed.error || "No text was saved.");
    },
  );
}

/**
 * A picture of the lecture page that was fetched and looked at, but shows no
 * text (a photo or a drawing). The AI is told about it instead of losing the
 * whole lecture over it. A picture that could not be fetched is not one.
 */
const wordlessPicture = (item: ArchiveItem) =>
  /-a\d+$/.test(item.id) &&
  (item.format === "image" || IMAGE_EXTENSION.test(item.format ?? "")) &&
  item.status === "error" &&
  /^No readable text/.test(item.error ?? "");

/** The collection lock covers discovery, merging and extraction, not just downloads. */
export async function prepareQuizContext(
  record: RunRecord,
  quiz: Quiz,
  signal: AbortSignal,
  progress: (message: string) => Promise<void>,
): Promise<{ notes: string; context: StudyContext }> {
  return navigator.locks.request(
    "zenrich-collection",
    { ifAvailable: true },
    async (lock) => {
      if (!lock)
        throw new Error(
          "Another collection is running. Wait for it to finish, then resume Study.",
        );
      signal.throwIfAborted();
      await progress(
        "Preparing the preceding lecture and its attached materials…",
      );
      const lecture = await precedingLecture(
        record.checkpoint.materialUrl,
        signal,
      );
      const items = await collectLecture(record, lecture, signal, progress);
      const missing = items.filter(
        (i) => !wordlessPicture(i) && (i.status !== "done" || !i.text.trim()),
      );
      if (missing.length)
        throw new Error(
          `Lecture context is incomplete: ${missing.map((i) => `${i.title}: ${i.error || "no text"}`).join("; ")}`,
        );
      const sources: StudyContext["sources"] = [];
      const parts: string[] = [];
      for (const item of items) {
        const edited = item.noteId
          ? await db.notes.get(item.noteId)
          : undefined;
        const text = edited
          ? edited.body
          : wordlessPicture(item)
            ? "[A picture without readable text. Its content is not described here.]"
            : item.text;
        if (!text.trim())
          throw new Error(
            `The saved text for ${item.title} is empty. Review it before resuming.`,
          );
        sources.push({ id: item.id, title: item.title, url: item.sourceUrl });
        parts.push(
          `[S${sources.length}] ${item.title}\nSource: ${item.sourceUrl}\n\n${text}`,
        );
      }
      const settings = await getSettings();
      for (const id of new Set(settings.studyExtraNoteIds ?? [])) {
        const note = await db.notes.get(id);
        if (!note || note.archivedAt || items.some((i) => i.noteId === id))
          continue;
        sources.push({ id: note.id, title: note.title, url: note.sourceUrl });
        parts.push(
          `[S${sources.length}] Additional note: ${note.title}\n\n${note.body}`,
        );
      }
      const notes = parts.join("\n\n---\n\n");
      // The budget is checked when answering: a single-choice quiz over budget
      // is answered from the most related passages (fitQuizNotes).
      const prompt = JSON.stringify({ quiz, notes });
      return {
        notes,
        context: {
          status: "ready",
          sources,
          fingerprint: await contextFingerprint(prompt),
          prompt,
        },
      };
    },
  );
}
