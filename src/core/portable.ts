import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { db, newNote } from "./db";
import { withWorkspaceImport } from "./workspace-import";
import { safeSourceUrl } from "../archive/model";
import {
  backupSchema,
  maxCards,
  maxDecks,
  captureSchema,
  type Backup,
  type Capture,
  type Media,
} from "./schema";
const MAX_BYTES = 200 * 1024 * 1024;
export const download = async (
  name: string,
  content: BlobPart,
  type?: string,
) => !!(await saveFile(name, content, type));
/** Write a file the student has chosen in the desktop save dialog. */
export async function writeSaved(target: string, bytes: Uint8Array) {
  const { writeFile } = await import("@tauri-apps/plugin-fs");
  await writeFile(target, bytes);
}
/** Save a file. The desktop app returns where, false when it was cancelled. */
export async function saveFile(
  name: string,
  content: BlobPart,
  type = "application/octet-stream",
): Promise<string | boolean> {
  const contentBlob = new Blob([content], { type });
  if ("__TAURI_INTERNALS__" in window) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const target = await save({ defaultPath: name });
    if (target)
      await writeSaved(target, new Uint8Array(await contentBlob.arrayBuffer()));
    return target ?? false;
  }
  const url = URL.createObjectURL(contentBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
export async function createWorkspaceArchive() {
  const [notes, tasks, cards, decks, media, archives, jobs, quizLogs] =
    await db.transaction(
      "r",
      [
        db.notes,
        db.tasks,
        db.cards,
        db.decks,
        db.media,
        db.courseArchives,
        db.transcriptionJobs,
        db.quizLogs,
      ],
      () =>
        Promise.all([
          db.notes.toArray(),
          db.tasks.toArray(),
          db.cards.toArray(),
          db.decks.toArray(),
          db.media.toArray(),
          db.courseArchives.toArray(),
          db.transcriptionJobs.toArray(),
          db.quizLogs.toArray(),
        ]),
    );
  const data: Backup = {
    format: "zenrich",
    version: 3,
    exportedAt: new Date().toISOString(),
    notes,
    tasks,
    cards,
    decks,
    courseArchives: archives.map((archive) => ({
      ...archive,
      sourceUrl: safeSourceUrl(archive.sourceUrl),
      items: archive.items.map((item) => ({
        ...item,
        text: notes.find((n) => n.id === item.noteId)?.body ?? item.text,
        sourceUrl: safeSourceUrl(item.sourceUrl),
        files: [],
      })),
    })),
    ...(quizLogs.length && { quizLogs }),
    ...(jobs.length && {
      transcriptionJobs: jobs.map(({ baseUrl, model, ...job }) => job),
    }),
  };
  const entries: Record<string, Uint8Array> = {
    "workspace.json": strToU8(JSON.stringify(data)),
  };
  let size = entries["workspace.json"].byteLength;
  if (size > MAX_BYTES)
    throw new Error("Backup exceeds 200 MB. Export individual notes first.");
  for (const m of media) {
    size += m.blob.size;
    if (size > MAX_BYTES)
      throw new Error(
        "Backup exceeds 200 MB. Export individual notes or remove large media first.",
      );
    entries[`media/${m.id}`] = new Uint8Array(await m.blob.arrayBuffer());
    entries[`media/${m.id}.json`] = strToU8(
      JSON.stringify({ name: m.name, type: m.type }),
    );
  }
  const out = zipSync(entries, { level: 0 });
  // Include ZIP headers and per-record metadata in the importer file limit.
  if (out.byteLength > MAX_BYTES) {
    throw new Error(
      "Backup exceeds 200 MB. Export individual notes or remove large media first.",
    );
  }
  return out;
}
export async function exportWorkspace() {
  const out = await createWorkspaceArchive();
  return await download(
    `zenrich-${new Date().toISOString().slice(0, 10)}.zenrich`,
    out.buffer as ArrayBuffer,
  );
}
/**
 * Saves a captured passage or bookmark as a Library note, plus a task when it
 * has a deadline. Returns the new note's id.
 */
export async function saveCapture(c: Capture): Promise<string> {
  const body =
    c.text +
    (c.mediaTime === undefined
      ? ""
      : `\n\nPlayback position: ${Math.floor(c.mediaTime / 60)}:${String(Math.floor(c.mediaTime % 60)).padStart(2, "0")}`);
  const note = newNote({
    title: c.title,
    body,
    kind: "capture",
    sourceUrl: c.url,
  });
  await db.transaction("rw", [db.notes, db.tasks], async () => {
    await db.notes.add(note);
    if (c.deadline)
      await db.tasks.add({
        id: crypto.randomUUID(),
        title: c.title,
        course: c.site === "portal" ? "ZEN Portal" : "ZEN Study",
        due: c.deadline,
        done: false,
        createdAt: Date.now(),
      });
  });
  return note.id;
}

export async function importWorkspace(file: File) {
  return withWorkspaceImport(() => readWorkspace(file));
}
async function readWorkspace(file: File) {
  if (file.size > MAX_BYTES)
    throw new Error("Import must be smaller than 200 MB.");
  let files: Record<string, Uint8Array> = {};
  let raw: unknown;
  if (file.name.endsWith(".zenrich") || file.name.endsWith(".zip")) {
    let total = 0;
    let count = 0;
    files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter(entry) {
        if (++count > 20001) throw new Error("Archive has too many entries.");
        total += entry.originalSize;
        if (total > MAX_BYTES)
          throw new Error("Expanded archive exceeds 200 MB.");
        return true;
      },
    });
    if (!files["workspace.json"]) throw new Error("Not a Zenrich backup.");
    raw = JSON.parse(strFromU8(files["workspace.json"]));
  } else raw = JSON.parse(await file.text());
  const capture = captureSchema.safeParse(raw);
  if (capture.success) {
    await saveCapture(capture.data);
    return capture.data.deadline
      ? "Capture and deadline added."
      : "Captured page added to Library.";
  }
  const data = backupSchema.parse(raw);
  // Import is additive. Remap identifiers, never silently overwrite local work.
  const mediaToAdd: Media[] = [];
  const noteIds = new Map<string, string>();
  const mediaIds = new Map<string, string>();
  const notes = data.notes.map((n) => {
    const mediaId = n.mediaId ? crypto.randomUUID() : undefined;
    if (n.mediaId && mediaId) {
      const bytes = files[`media/${n.mediaId}`];
      if (!bytes)
        throw new Error(
          "Backup is missing lecture media. No data was imported.",
        );
      const info = JSON.parse(
        strFromU8(files[`media/${n.mediaId}.json`] ?? strToU8("{}")),
      );
      mediaIds.set(n.mediaId, mediaId);
      mediaToAdd.push({
        id: mediaId,
        name: typeof info.name === "string" ? info.name : "lecture",
        type:
          typeof info.type === "string"
            ? info.type
            : "application/octet-stream",
        blob: new Blob([bytes.buffer as ArrayBuffer]),
      });
    }
    const id = crypto.randomUUID();
    noteIds.set(n.id, id);
    return { ...n, id, mediaId };
  });
  const deckIds = new Map<string, string>();
  const decks = (data.decks ?? []).map((d) => {
    if (deckIds.has(d.id)) throw new Error("Duplicate deck ID in backup.");
    const id = crypto.randomUUID();
    deckIds.set(d.id, id);
    return { ...d, id };
  });
  const cards = data.cards.map((card) => {
    const deckId = card.deckId && deckIds.get(card.deckId);
    if (card.deckId && !deckId) throw new Error("Missing deck in backup.");
    const citation = card.citation;
    return {
      ...card,
      id: crypto.randomUUID(),
      deckId,
      // A deleted note leaves the original title and quoted passage intact.
      citation: citation && {
        ...citation,
        noteId: citation.noteId && noteIds.get(citation.noteId),
      },
    };
  });
  const archives = (data.courseArchives ?? []).map((a) => ({
    ...a,
    id: crypto.randomUUID(),
    sourceUrl: safeSourceUrl(a.sourceUrl),
    items: a.items.map((item) => ({
      ...item,
      sourceUrl: safeSourceUrl(item.sourceUrl),
      files: [],
      noteId: item.noteId ? noteIds.get(item.noteId) : undefined,
    })),
  }));
  // A job that has not saved a transcript yet has nothing to reconnect.
  const jobs = (data.transcriptionJobs ?? []).flatMap((job) => {
    const audioId = noteIds.get(job.audioId);
    const mediaId = mediaIds.get(job.mediaId);
    const transcriptId = noteIds.get(job.transcriptId);
    return audioId && mediaId && transcriptId
      ? [{ ...job, audioId, mediaId, transcriptId, baseUrl: "", model: "" }]
      : [];
  });
  let importedTaskCount = 0;
  await db.transaction(
    "rw",
    [
      db.notes,
      db.tasks,
      db.cards,
      db.decks,
      db.media,
      db.courseArchives,
      db.transcriptionJobs,
      db.quizLogs,
    ],
    async () => {
      // An additive restore must itself still fit in a restorable backup.
      if (
        (await db.cards.count()) + cards.length > maxCards ||
        (await db.decks.count()) + decks.length > maxDecks
      )
        throw new Error("Import exceeds the workspace card or deck limit.");
      if (decks.length) {
        const names = new Set(
          (await db.decks.toArray()).map((d) => d.name.toLowerCase()),
        );
        for (const deck of decks) {
          const original = deck.name;
          let n = 2;
          while (names.has(deck.name.toLowerCase())) {
            const suffix = ` (${n++})`;
            deck.name = original.slice(0, 200 - suffix.length) + suffix;
          }
          names.add(deck.name.toLowerCase());
        }
      }
      await db.notes.bulkAdd(notes);
      // Study deadlines have stable source IDs used by the next sync. Preserve
      // them across backups, but never overwrite an existing local task. Other
      // tasks remain additive and receive a fresh ID as before.
      for (const task of data.tasks) {
        const studyDeadline = /^zenstudy:(?:report|test):\d+:\d+$/.test(
          task.id,
        );
        if (studyDeadline) {
          if (!(await db.tasks.get(task.id))) {
            await db.tasks.add(task);
            importedTaskCount++;
          }
        } else {
          await db.tasks.add({ ...task, id: crypto.randomUUID() });
          importedTaskCount++;
        }
      }
      await db.decks.bulkAdd(decks);
      await db.cards.bulkAdd(cards);
      await db.media.bulkAdd(mediaToAdd);
      await db.courseArchives.bulkAdd(archives);
      await db.transcriptionJobs.bulkAdd(jobs);
      // A test is known by its page: keep the record already here.
      for (const log of data.quizLogs ?? [])
        if (!(await db.quizLogs.get(log.id))) await db.quizLogs.add(log);
    },
  );
  return `Imported ${notes.length} notes, ${importedTaskCount} tasks, ${data.cards.length} review cards and ${archives.length} course collections. Existing Study deadlines were kept. Original course files remain on the source computer.`;
}
