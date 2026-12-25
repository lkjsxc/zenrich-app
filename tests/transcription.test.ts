import "fake-indexeddb/auto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { db, newNote, removeNote } from "../src/core/db";
import { AUDIO_RATE, wavFile } from "../src/core/audio";
import { DEFAULT_SPEECH, transcribeRecording } from "../src/ai/transcription";

beforeEach(async () => {
  await Promise.all([
    db.notes.clear(),
    db.media.clear(),
    db.transcriptionJobs.clear(),
  ]);
  vi.stubGlobal("navigator", {
    locks: {
      request: async (
        _: string,
        _options: unknown,
        run: (lock: object) => Promise<unknown>,
      ) => run({}),
    },
  });
});
afterEach(() => vi.unstubAllGlobals());
async function recording() {
  const note = newNote({
    kind: "lecture",
    title: "Lecture",
    course: "Anthropology",
    sourceUrl: "https://example.org/lesson",
    mediaId: "audio",
  });
  const media = {
    id: "audio",
    name: "lecture.wav",
    type: "audio/wav",
    blob: new Blob(["test"]),
  };
  await db.notes.add(note);
  await db.media.add(media);
  return { note, media };
}
const decode = async () => new Float32Array(AUDIO_RATE * 250);
describe("durable audio transcription", () => {
  it("keeps completed sections after failure and resumes without repeating them", async () => {
    const { note, media } = await recording(),
      signal = new AbortController().signal;
    const send = vi
      .fn()
      .mockResolvedValueOnce("first section")
      .mockRejectedValueOnce(new Error("busy"));
    await expect(
      transcribeRecording(
        note,
        media,
        DEFAULT_SPEECH,
        signal,
        () => {},
        false,
        decode,
        send,
      ),
    ).rejects.toThrow("busy");
    const job = await db.transcriptionJobs.get(note.id);
    expect(job).toMatchObject({ nextSeconds: 115, complete: false });
    expect(await db.notes.get(job!.transcriptId)).toMatchObject({
      course: note.course,
      sourceUrl: note.sourceUrl,
    });
    const resume = vi
      .fn()
      .mockResolvedValueOnce("second section")
      .mockResolvedValueOnce("last section");
    const id = await transcribeRecording(
      note,
      media,
      DEFAULT_SPEECH,
      signal,
      () => {},
      false,
      decode,
      resume,
    );
    const transcript = await db.notes.get(id!);
    expect(transcript!.body.match(/first section/g)).toHaveLength(1);
    expect(transcript!.body).toContain("## 1:55–3:50");
    expect(transcript!.body).toContain("## 3:50–4:10");
    expect(resume).toHaveBeenCalledTimes(2);
    expect(await db.transcriptionJobs.get(note.id)).toMatchObject({
      nextSeconds: 250,
      complete: true,
    });
    await expect(
      transcribeRecording(
        note,
        media,
        DEFAULT_SPEECH,
        signal,
        () => {},
        false,
        decode,
        resume,
      ),
    ).rejects.toThrow("complete");
    expect(resume).toHaveBeenCalledTimes(2);
  });
  it("keeps a sentence across two minutes in one section and loses no audio", async () => {
    const { note, media } = await recording();
    // Speech throughout, except for a pause at 113.0-113.8 seconds and a
    // breath at 118.8-119.0 seconds.
    const audio = new Float32Array(AUDIO_RATE * 123).fill(0.1);
    audio.fill(0, AUDIO_RATE * 113, AUDIO_RATE * 113.8);
    audio.fill(0, AUDIO_RATE * 118.8, AUDIO_RATE * 119);
    const seconds: number[] = [];
    const id = await transcribeRecording(
      note,
      media,
      DEFAULT_SPEECH,
      new AbortController().signal,
      () => {},
      false,
      async () => audio,
      async (_base, _model, file) => {
        seconds.push((file.size - 44) / 2 / AUDIO_RATE);
        return "x";
      },
    );
    expect(seconds).toHaveLength(2);
    expect(seconds[0]).toBeCloseTo(113.4, 1);
    expect(seconds[0] + seconds[1]).toBeCloseTo(123, 6);
    expect((await db.notes.get(id!))!.body).toContain("## 1:53–2:03");
  });
  it("does not append a cancelled response, and preserves previous text on a new transcript", async () => {
    const { note, media } = await recording(),
      controller = new AbortController();
    const send = vi.fn(async () => {
      controller.abort();
      return "must not be saved";
    });
    await expect(
      transcribeRecording(
        note,
        media,
        DEFAULT_SPEECH,
        controller.signal,
        () => {},
        false,
        decode,
        send,
      ),
    ).rejects.toThrow();
    const old = await db.transcriptionJobs.get(note.id);
    expect((await db.notes.get(old!.transcriptId))!.body).not.toContain(
      "must not be saved",
    );
    await transcribeRecording(
      note,
      media,
      DEFAULT_SPEECH,
      new AbortController().signal,
      () => {},
      true,
      async () => new Float32Array(AUDIO_RATE),
      async () => "new transcript",
    );
    expect(await db.notes.count()).toBe(3);
    expect((await db.transcriptionJobs.get(note.id))!.transcriptId).not.toBe(
      old!.transcriptId,
    );
  });
  it("refuses endpoint changes and concurrent windows", async () => {
    const { note, media } = await recording();
    await expect(
      transcribeRecording(
        note,
        media,
        DEFAULT_SPEECH,
        new AbortController().signal,
        () => {},
        false,
        decode,
        async () => {
          throw new Error("offline");
        },
      ),
    ).rejects.toThrow("offline");
    const send = vi.fn();
    await expect(
      transcribeRecording(
        note,
        media,
        { ...DEFAULT_SPEECH, baseUrl: "https://example.org/v1" },
        new AbortController().signal,
        () => {},
        false,
        decode,
        send,
      ),
    ).rejects.toThrow("connection changed");
    vi.stubGlobal("navigator", {
      locks: {
        request: async (
          _: string,
          _opts: unknown,
          fn: (lock: null) => Promise<unknown>,
        ) => fn(null),
      },
    });
    await expect(
      transcribeRecording(
        note,
        media,
        DEFAULT_SPEECH,
        new AbortController().signal,
        () => {},
        false,
        decode,
        send,
      ),
    ).rejects.toThrow("Another window");
    expect(send).not.toHaveBeenCalled();
  });
  it("does not resurrect a recording deleted during a request", async () => {
    const { note, media } = await recording();
    await expect(
      transcribeRecording(
        note,
        media,
        DEFAULT_SPEECH,
        new AbortController().signal,
        () => {},
        false,
        decode,
        async () => {
          await removeNote(note.id);
          return "late result";
        },
      ),
    ).rejects.toThrow("changed");
    expect(await db.notes.get(note.id)).toBeUndefined();
    expect(await db.transcriptionJobs.get(note.id)).toBeUndefined();
    expect((await db.notes.toArray())[0].body).not.toContain("late result");
  });
  it("encodes bounded mono PCM without clipping overflow", async () => {
    const data = new DataView(
      await wavFile(new Float32Array([-2, 0, 2])).arrayBuffer(),
    );
    expect(data.getUint32(24, true)).toBe(AUDIO_RATE);
    expect(data.getUint16(22, true)).toBe(1);
    expect(data.getInt16(44, true)).toBe(-32768);
    expect(data.getInt16(48, true)).toBe(32767);
  });
});
