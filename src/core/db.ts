import Dexie, { type EntityTable } from "dexie";
import { isLocalProvider } from "../ai/local-provider";
import { withWorkspaceImport } from "./workspace-import";
import type { RunRecord } from "../study/model";
import type { QuizLog } from "../study/quiz-log";
import type { CourseArchive, ArchiveJob } from "../archive/model";
import {
  defaultSettings,
  type Note,
  type Task,
  type Card,
  type Deck,
  type Settings,
  type Vector,
  type Media,
  type TranscriptionJob,
} from "./schema";
export const db = new Dexie("zenrich") as Dexie & {
  notes: EntityTable<Note, "id">;
  tasks: EntityTable<Task, "id">;
  cards: EntityTable<Card, "id">;
  decks: EntityTable<Deck, "id">;
  settings: EntityTable<Settings, "id">;
  vectors: EntityTable<Vector, "id">;
  media: EntityTable<Media, "id">;
  studyRuns: EntityTable<RunRecord, "id">;
  transcriptionJobs: EntityTable<TranscriptionJob, "audioId">;
  courseArchives: EntityTable<CourseArchive, "id">;
  archiveJobs: EntityTable<ArchiveJob, "id">;
  quizLogs: EntityTable<QuizLog, "id">;
};
db.version(1).stores({
  notes: "id,updatedAt,course,kind",
  tasks: "id,due,course",
  cards: "id,due,course",
  settings: "id",
  vectors: "id,noteId,model",
  media: "id",
});
db.version(2).stores({ studyRuns: "id,plan.course,updatedAt" });
db.version(3).stores({ transcriptionJobs: "audioId,transcriptId" });
db.version(4)
  .stores({
    courseArchives: "id,courseId,updatedAt",
    archiveJobs: "id,archiveId,courseId,updatedAt",
  })
  .upgrade(async (tx) => {
    await tx.table("settings").toCollection().modify({ theme: "light" });
    await tx
      .table("vectors")
      .filter((v) => String(v.model).startsWith("embeddinggemma"))
      .delete();
  });
// 0.7: move every existing workspace to the system-following theme.
db.version(5)
  .stores({})
  .upgrade(async (tx) => {
    await tx.table("settings").toCollection().modify({ theme: "system" });
  });
db.version(6).stores({ decks: "id,name", cards: "id,due,course,deckId" });
db.version(7).stores({ quizLogs: "id,courseId" });
// 0.6.44: the Focus timer is gone, and Planner is off until it is turned on in
// Customize tools. Tasks and synced deadlines stay where they are.
db.version(8)
  .stores({})
  .upgrade(async (tx) => {
    await tx
      .table("settings")
      .toCollection()
      .modify((s) => {
        if (Array.isArray(s.modules))
          s.modules = s.modules.filter(
            (id: string) => id !== "planner" && id !== "focus",
          );
      });
  });
// 0.6.48: the volume belongs to each tab, not to ZEN Study's videos. The
// chosen level is where new tabs start; a mute was for that sitting.
db.version(9)
  .stores({})
  .upgrade(async (tx) => {
    await tx
      .table("settings")
      .toCollection()
      .modify((s) => {
        const level = s.videoVolume?.level;
        if (level > 0 && level <= 1) s.tabVolume = level;
        delete s.videoVolume;
      });
  });

export async function getSettings() {
  return (await db.settings.get("main")) ?? structuredClone(defaultSettings);
}
export async function updateSettings(update: Partial<Settings>) {
  const current = await getSettings();
  const next: Settings = { ...current, ...update, id: "main" };
  if (update.provider) {
    if (!isLocalProvider(update.provider)) delete next.lastOnlineProvider;
    else if (!isLocalProvider(current.provider))
      next.lastOnlineProvider = current.provider;
  }
  await db.settings.put(next);
}
export function newNote(partial: Partial<Note> = {}): Note {
  return {
    id: crypto.randomUUID(),
    title: "Untitled note",
    body: "",
    course: "",
    kind: "note",
    sourceUrl: "",
    pinned: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...partial,
  };
}
export async function removeNote(id: string) {
  await db.transaction(
    "rw",
    [db.notes, db.vectors, db.media, db.transcriptionJobs],
    async () => {
      const note = await db.notes.get(id);
      if (note?.mediaId) await db.media.delete(note.mediaId);
      await db.vectors.where("noteId").equals(id).delete();
      await db.notes.delete(id);
      await db.transcriptionJobs.delete(id);
      await db.transcriptionJobs.where("transcriptId").equals(id).delete();
    },
  );
}
/** Remove learning records only while background writers are idle. */
export async function resetWorkspaceData() {
  if (typeof navigator === "undefined" || !navigator.locks)
    throw new Error(
      "Use a browser with Web Locks support to erase workspace data safely across windows.",
    );
  return withWorkspaceImport(
    clearWorkspaceData,
    "Wait for imports to finish before erasing workspace data.",
  );
}
async function clearWorkspaceData() {
  const tables = [
    db.notes,
    db.tasks,
    db.cards,
    db.decks,
    db.vectors,
    db.media,
    db.studyRuns,
    db.transcriptionJobs,
    db.courseArchives,
    db.archiveJobs,
    db.quizLogs,
  ];
  const clear = () =>
    db.transaction("rw", [...tables, db.settings], async () => {
      // Study can prepare another collection after its current one finishes.
      // Check in the clearing transaction so an active background run survives
      // a refused erase with all of its learning data intact.
      if (
        (await db.studyRuns.toArray()).some((run) =>
          ["running", "waiting"].includes(run.status),
        )
      )
        throw new Error("Stop Study before erasing workspace data.");
      for (const table of tables) await table.clear();
      await updateSettings({ studyRunId: undefined, studyExtraNoteIds: [] });
    });
  // Hold the same locks as collectors (including offscreen Study context
  // preparation) and deadline sync until the transaction has committed. A
  // heartbeat or a view-local controller cannot reliably detect another tab.
  if (typeof navigator !== "undefined" && navigator.locks)
    await navigator.locks.request(
      "zenrich-collection",
      { ifAvailable: true },
      async (collection) => {
        if (!collection)
          throw new Error(
            "Stop the active collection before erasing workspace data.",
          );
        await navigator.locks.request(
          "zenrich-study-deadlines",
          { ifAvailable: true },
          async (deadlines) => {
            if (!deadlines)
              throw new Error(
                "Wait for Study deadline sync to finish before erasing workspace data.",
              );
            await clear();
          },
        );
      },
    );
  else await clear();
}
