import { db, newNote } from "../core/db";
import type { Media, Note } from "../core/schema";
import { LocalArchive } from "./native";
import { localText, waitLocal } from "./runner";

export async function transcribeLocally(
  note: Note,
  media: Media,
  signal: AbortSignal,
  progress: (s: string) => void,
  restart = false,
) {
  if (!navigator.locks)
    throw new Error(
      "Use a browser with Web Locks support, such as current Edge, Chrome, Firefox, or Safari.",
    );
  return navigator.locks.request(
    "zenrich-transcription",
    { ifAvailable: true },
    async (lock) => {
      if (!lock)
        throw new Error(
          "Another window is transcribing. Finish or cancel that job first.",
        );
      return runLocalTranscription(note, media, signal, progress, restart);
    },
  );
}

const SPEECH_READY = "zenrich.speech-ready";
/** When the local speech models last checked out; a hint, not a guarantee. */
export function speechReadyAt() {
  try {
    return Number(localStorage.getItem(SPEECH_READY)) || 0;
  } catch {
    return 0;
  }
}
async function prepareSpeechModels(
  local: LocalArchive,
  signal: AbortSignal,
  progress: (s: string) => void,
) {
  await local.call("prepare", {});
  await waitLocal(local, "prepare", signal, async (s) => progress(s));
  markSpeechReady();
}
/** Records a passed speech setup (desktop helper or Edge helper). */
export function markSpeechReady() {
  try {
    localStorage.setItem(SPEECH_READY, String(Date.now()));
  } catch {}
  for (const listener of speechListeners) listener();
}
const speechListeners = new Set<() => void>();
/** For `useSyncExternalStore`: Settings shows the hint in two places. */
export function onSpeechReady(listener: () => void) {
  speechListeners.add(listener);
  return () => void speechListeners.delete(listener);
}
/** Downloads (once) and verifies the speech models without transcribing. */
export async function prepareSpeech(
  signal: AbortSignal,
  progress: (s: string) => void,
) {
  const local = new LocalArchive();
  try {
    await local.connect();
    await prepareSpeechModels(local, signal, progress);
  } finally {
    local.close();
  }
}

async function runLocalTranscription(
  note: Note,
  media: Media,
  signal: AbortSignal,
  progress: (s: string) => void,
  restart: boolean,
) {
  const local = new LocalArchive();
  const saved = await db.transcriptionJobs.get(note.id);
  if (saved?.complete && !restart)
    throw new Error(
      "This transcript is complete. Open it in Library or start a new one.",
    );
  if (
    saved &&
    !restart &&
    (saved.mediaId !== media.id || saved.baseUrl !== "native:local")
  )
    throw new Error(
      "The recording or speech connection changed. Start a new transcript to keep the previous result.",
    );
  const transcriptId =
    !restart && saved ? saved.transcriptId : crypto.randomUUID();
  const transcriptBefore = await db.notes.get(transcriptId);
  const job = `recording-${transcriptId}`;
  try {
    await local.connect();
    await prepareSpeechModels(local, signal, progress);
    const existing: string[] = (await local.call("files", { job })).files;
    if (!existing.includes("audio.wav") && !existing.includes("recording.bin"))
      await local.upload(
        job,
        "recording.bin",
        new Response(media.blob),
        signal,
      );
    await db.transaction(
      "rw",
      [db.notes, db.media, db.transcriptionJobs],
      async () => {
        if (!(await db.notes.get(note.id)) || !(await db.media.get(media.id)))
          throw new Error("The recording was removed.");
        await db.transcriptionJobs.put({
          audioId: note.id,
          mediaId: media.id,
          transcriptId,
          baseUrl: "native:local",
          model: "qwen3-asr-0.6b",
          nextSeconds: 0,
          duration: 0,
          complete: false,
        });
      },
    );
    await local.call("transcribe", {
      job,
      files: ["recording.bin"],
      keepVideo: false,
    });
    const result = await waitLocal(local, job, signal, async (s) =>
      progress(s),
    );
    const text = await localText(local, job, result.file);
    signal.throwIfAborted();
    if (!text.trim())
      throw new Error(
        "No speech was recognized. The extracted audio remains saved.",
      );
    await db.transaction(
      "rw",
      [db.notes, db.media, db.transcriptionJobs],
      async () => {
        const currentJob = await db.transcriptionJobs.get(note.id);
        const currentTranscript = await db.notes.get(transcriptId);
        if (
          !(await db.notes.get(note.id)) ||
          !(await db.media.get(media.id)) ||
          currentJob?.transcriptId !== transcriptId ||
          (transcriptBefore && !currentTranscript)
        )
          throw new Error(
            "The recording or transcript changed in another window. Review it before resuming.",
          );
        // A prior completion may have saved a transcript before its checkpoint.
        // Keep it and any edits rather than silently replacing the user's work.
        if (!currentTranscript)
          await db.notes.add(
            newNote({
              id: transcriptId,
              title: `${note.title} · Transcript`.slice(0, 300),
              body: text,
              course: note.course,
              sourceUrl: note.sourceUrl,
              kind: "transcript",
            }),
          );
        await db.transcriptionJobs.update(note.id, {
          nextSeconds: result.duration,
          duration: result.duration,
          complete: true,
        });
      },
    );
  } finally {
    local.close();
  }
}
