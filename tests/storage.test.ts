import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach } from "vitest";
import { db, newNote, removeNote } from "../src/core/db";
import { createWorkspaceArchive, importWorkspace } from "../src/core/portable";
import { saveNoteFields } from "../src/core/note-editing";
import { zipSync, strToU8 } from "fflate";
beforeEach(async () => {
  await Promise.all([
    db.notes.clear(),
    db.tasks.clear(),
    db.cards.clear(),
    db.media.clear(),
    db.vectors.clear(),
    db.courseArchives.clear(),
  ]);
});
describe("portable local data", () => {
  it("saves edits without undoing a concurrent pin or resurrecting a deleted page", async () => {
    const original = newNote();
    await db.notes.add(original);
    await db.notes.update(original.id, { pinned: true });
    await saveNoteFields({ ...original, title: "", body: "A retained edit" });
    expect(await db.notes.get(original.id)).toMatchObject({
      title: "Untitled note",
      body: "A retained edit",
      pinned: true,
    });
    await removeNote(original.id);
    await saveNoteFields({ ...original, body: "Delayed save" });
    expect(await db.notes.count()).toBe(0);
  });
  it("adds fresh IDs when importing without replacing local work", async () => {
    const note = newNote({ id: "shared", title: "Local" });
    await db.notes.add(note);
    const data = {
      format: "zenrich",
      version: 1,
      exportedAt: "2026-10-25",
      notes: [{ ...note, title: "Imported" }],
      tasks: [],
      cards: [],
    };
    await importWorkspace(new File([JSON.stringify(data)], "backup.json"));
    expect(await db.notes.count()).toBe(2);
    expect((await db.notes.get("shared"))?.title).toBe("Local");
  });
  it("rejects a missing audio file before making any changes", async () => {
    const note = newNote({ mediaId: "missing", kind: "lecture" });
    const data = {
      format: "zenrich",
      version: 1,
      exportedAt: "2026-10-25",
      notes: [note],
      tasks: [],
      cards: [],
    };
    await expect(
      importWorkspace(new File([JSON.stringify(data)], "broken.json")),
    ).rejects.toThrow("missing lecture media");
    expect(await db.notes.count()).toBe(0);
  });
  it("imports media and reconnects it with new identifiers atomically", async () => {
    const note = newNote({ mediaId: "m", kind: "lecture" });
    const data = {
      format: "zenrich",
      version: 1,
      exportedAt: "2026-10-25",
      notes: [note],
      tasks: [],
      cards: [],
    };
    const zip = zipSync({
      "workspace.json": strToU8(JSON.stringify(data)),
      "media/m": new Uint8Array([1, 2, 3]),
      "media/m.json": strToU8(
        JSON.stringify({ name: "a.wav", type: "audio/wav" }),
      ),
    });
    await importWorkspace(
      new File([zip.buffer as ArrayBuffer], "backup.zenrich"),
    );
    const n = (await db.notes.toArray())[0];
    expect(n.id).not.toBe(note.id);
    expect(n.mediaId).not.toBe("m");
    expect((await db.media.get(n.mediaId!))?.blob.size).toBe(3);
  });
  it("imports Portal deadlines alongside captured text", async () => {
    await importWorkspace(
      new File(
        [
          JSON.stringify({
            format: "zenrich-capture",
            version: 1,
            title: "Register for workshop",
            text: "Details",
            url: "https://portal.zen.ac.jp/",
            capturedAt: 1,
            site: "portal",
            deadline: "2026-11-01",
          }),
        ],
        "capture.json",
      ),
    );
    expect(await db.notes.count()).toBe(1);
    expect((await db.tasks.toArray())[0].due).toBe("2026-11-01");
  });
  it("retains archived work and course text in backups while remapping note references", async () => {
    const note = newNote({
      title: "Saved lecture",
      body: "Edited transcript",
      archivedAt: 123,
    });
    await db.notes.add(note);
    await db.tasks.add({
      id: "task",
      title: "Deadline",
      course: "Course",
      due: "2026-11-01",
      done: false,
      createdAt: 1,
      archivedAt: 124,
    });
    await db.cards.add({
      id: "card",
      front: "Question",
      back: "Answer",
      course: "Course",
      due: 1,
      interval: 0,
      reviews: 0,
      archivedAt: 125,
    });
    await db.courseArchives.add({
      id: "archive",
      courseId: "10",
      title: "Course",
      sourceUrl: "https://www.nnn.ed.nico/courses/10",
      chapters: [{ id: "20", title: "Chapter", order: 0 }],
      createdAt: 1,
      updatedAt: 1,
      keepVideo: false,
      items: [
        {
          id: "item",
          courseId: "10",
          chapterId: "20",
          materialId: "30",
          chapterTitle: "Chapter",
          title: "Lecture",
          order: 0,
          kind: "audio",
          sourceUrl: "https://www.nnn.ed.nico/courses/10",
          selected: true,
          status: "done",
          text: "Old text",
          noteId: note.id,
          files: ["local/audio.wav"],
        },
      ],
    });
    const backup = await createWorkspaceArchive();
    await db.notes.clear();
    await db.tasks.clear();
    await db.cards.clear();
    await db.courseArchives.clear();
    await importWorkspace(
      new File([backup.buffer as ArrayBuffer], "backup.zenrich"),
    );
    const restoredNote = (await db.notes.toArray())[0];
    const restored = (await db.courseArchives.toArray())[0];
    expect(restoredNote.archivedAt).toBe(123);
    expect((await db.tasks.toArray())[0].archivedAt).toBe(124);
    expect((await db.cards.toArray())[0].archivedAt).toBe(125);
    expect(restored.items[0]).toMatchObject({
      text: "Edited transcript",
      noteId: restoredNote.id,
      files: [],
    });
  });
  it("preserves Study deadline identities and avoids replacing existing local tasks on import", async () => {
    const deadline = {
      id: "zenstudy:report:10:20",
      title: "Report",
      course: "Course",
      due: "2026-11-01",
      done: true,
      createdAt: 1,
      archivedAt: 123,
    };
    const regularTask = {
      ...deadline,
      id: "personal",
      title: "Personal",
      archivedAt: undefined,
    };
    const data = {
      format: "zenrich",
      version: 2,
      exportedAt: "2026-10-27",
      notes: [],
      cards: [],
      tasks: [deadline, regularTask],
      courseArchives: [],
    };
    const file = () => new File([JSON.stringify(data)], "backup.json");
    await importWorkspace(file());
    expect(await db.tasks.get(deadline.id)).toMatchObject({
      done: true,
      archivedAt: 123,
    });
    expect(await db.tasks.get("personal")).toBeUndefined();
    expect(await db.tasks.count()).toBe(2);
    await db.tasks.update(deadline.id, {
      title: "Locally edited",
      done: false,
    });
    await importWorkspace(file());
    expect(await db.tasks.get(deadline.id)).toMatchObject({
      title: "Locally edited",
      done: false,
      archivedAt: 123,
    });
    expect(
      (await db.tasks.toArray()).filter((t) => t.title === "Personal").length,
    ).toBe(2);
    expect(await db.tasks.count()).toBe(3);
  });
  it("keeps a recording connected to its transcript after a restore", async () => {
    await db.transcriptionJobs.clear();
    const audio = newNote({ title: "Talk", kind: "lecture", mediaId: "m" });
    const transcript = newNote({ kind: "transcript", body: "Corrected text" });
    await db.notes.bulkAdd([audio, transcript]);
    await db.media.add({
      id: "m",
      name: "talk.wav",
      type: "audio/wav",
      blob: new Blob(["a"]),
    });
    await db.transcriptionJobs.add({
      audioId: audio.id,
      mediaId: "m",
      transcriptId: transcript.id,
      baseUrl: "https://speech.example/v1",
      model: "speech",
      nextSeconds: 60,
      duration: 60,
      complete: true,
    });
    const backup = await createWorkspaceArchive();
    expect(new TextDecoder().decode(backup)).not.toContain("speech.example");
    await Promise.all([
      db.notes.clear(),
      db.media.clear(),
      db.transcriptionJobs.clear(),
    ]);
    await importWorkspace(
      new File([backup.buffer as ArrayBuffer], "backup.zenrich"),
    );
    const notes = await db.notes.toArray();
    const restored = notes.find((n) => n.kind === "lecture")!;
    expect(await db.transcriptionJobs.get(restored.id)).toMatchObject({
      mediaId: restored.mediaId,
      transcriptId: notes.find((n) => n.kind === "transcript")!.id,
      nextSeconds: 60,
      complete: true,
    });
  });
  it("removes a note together with its derived index and media", async () => {
    const note = newNote({ mediaId: "m" });
    await db.notes.add(note);
    await db.media.add({
      id: "m",
      name: "a",
      type: "audio/wav",
      blob: new Blob(["a"]),
    });
    await db.vectors.add({
      id: "v",
      noteId: note.id,
      text: "a",
      values: [1],
      model: "m",
      fingerprint: "f",
    });
    await removeNote(note.id);
    expect(await db.notes.count()).toBe(0);
    expect(await db.vectors.count()).toBe(0);
    expect(await db.media.count()).toBe(0);
  });
});
