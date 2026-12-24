import "fake-indexeddb/auto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { db, newNote, removeNote } from "../src/core/db";

const state = vi.hoisted(() => ({
  onRead: undefined as undefined | (() => Promise<void>),
  text: "Machine transcript",
}));
vi.mock("../src/archive/native", () => ({
  LocalArchive: class {
    async connect() {}
    close() {}
    async upload(_job: string, _name: string, response: Response) {
      await response.arrayBuffer();
    }
    async call(method: string) {
      if (method === "files") return { files: [] };
      if (method === "status")
        return {
          state: "done",
          result: { file: "transcript.md", duration: 10 },
        };
      if (method === "read-text") {
        await state.onRead?.();
        return { text: state.text, done: true };
      }
      return {};
    }
  },
}));
import { transcribeLocally } from "../src/archive/audio";

beforeEach(async () => {
  state.onRead = undefined;
  state.text = "Machine transcript";
  vi.stubGlobal("navigator", {
    locks: {
      request: async (
        _name: string,
        _options: unknown,
        fn: (lock: object) => Promise<unknown>,
      ) => fn({}),
    },
  });
  await Promise.all([
    db.notes.clear(),
    db.media.clear(),
    db.transcriptionJobs.clear(),
  ]);
});
afterEach(() => {
  state.onRead = undefined;
  vi.unstubAllGlobals();
});
async function recording() {
  const media = {
    id: "media",
    name: "lecture.wav",
    type: "audio/wav",
    blob: new Blob(["audio"]),
  };
  const note = newNote({
    id: "recording",
    title: "Lecture",
    mediaId: media.id,
    kind: "lecture",
  });
  await db.notes.add(note);
  await db.media.add(media);
  return { note, media };
}
const signal = () => new AbortController().signal;
it("does not overwrite a previously saved transcript while recovering a checkpoint", async () => {
  const { note, media } = await recording();
  await db.notes.add(
    newNote({
      id: "transcript",
      title: "My title",
      body: "My edits",
      pinned: true,
      archivedAt: 123,
    }),
  );
  await db.transcriptionJobs.add({
    audioId: note.id,
    mediaId: media.id,
    transcriptId: "transcript",
    baseUrl: "native:local",
    model: "qwen3-asr-0.6b",
    nextSeconds: 0,
    duration: 0,
    complete: false,
  });
  await transcribeLocally(note, media, signal(), () => {});
  expect(await db.notes.get("transcript")).toMatchObject({
    title: "My title",
    body: "My edits",
    pinned: true,
    archivedAt: 123,
  });
  expect((await db.transcriptionJobs.get(note.id))?.complete).toBe(true);
});
it("does not create a transcript if the source is deleted during processing", async () => {
  const { note, media } = await recording();
  state.onRead = () => removeNote(note.id);
  await expect(
    transcribeLocally(note, media, signal(), () => {}),
  ).rejects.toThrow("changed in another window");
  expect(await db.notes.count()).toBe(0);
  expect(await db.transcriptionJobs.count()).toBe(0);
});
it("does not resurrect a transcript deleted while recovery is running", async () => {
  const { note, media } = await recording();
  await db.notes.add(newNote({ id: "transcript", body: "Previous work" }));
  await db.transcriptionJobs.add({
    audioId: note.id,
    mediaId: media.id,
    transcriptId: "transcript",
    baseUrl: "native:local",
    model: "qwen3-asr-0.6b",
    nextSeconds: 0,
    duration: 0,
    complete: false,
  });
  state.onRead = async () => {
    await db.notes.delete("transcript");
  };
  await expect(
    transcribeLocally(note, media, signal(), () => {}),
  ).rejects.toThrow("changed in another window");
  expect(await db.notes.get("transcript")).toBeUndefined();
});

it("does not save an empty transcript of a silent recording as complete", async () => {
  const { note, media } = await recording();
  state.text = "";
  await expect(
    transcribeLocally(note, media, signal(), () => {}),
  ).rejects.toThrow("No speech was recognized");
  expect(await db.notes.count()).toBe(1);
  expect((await db.transcriptionJobs.get(note.id))?.complete).toBe(false);
});

it("refuses to run concurrently with another transcription window", async () => {
  const { note, media } = await recording();
  vi.stubGlobal("navigator", {
    locks: {
      request: async (
        _name: string,
        _options: unknown,
        fn: (lock: null) => Promise<unknown>,
      ) => fn(null),
    },
  });
  await expect(
    transcribeLocally(note, media, signal(), () => {}),
  ).rejects.toThrow("Another window");
  expect(await db.transcriptionJobs.count()).toBe(0);
});
