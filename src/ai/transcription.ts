import { db, newNote } from "../core/db";
import type { Media, Note, TranscriptionJob } from "../core/schema";
import {
  AUDIO_RATE,
  AUDIO_CHUNK_SECONDS,
  decodeRecording,
  timeLabel,
  wavFile,
} from "../core/audio";
import { credentials } from "./credentials";
import { endpoint } from "./endpoint";
import { transcribeRemote } from "./providers";

export const SPEECH_ID = "speech";
export const DEFAULT_SPEECH = {
  baseUrl: "http://127.0.0.1:8765/v1",
  model: "qwen3-asr-0.6b",
};
export type SpeechConfig = typeof DEFAULT_SPEECH;

// The lock prevents two tabs from billing/transcribing the same recording twice.
// Only completed chunks are checkpointed; restoring a job never sends a request.
export async function transcribeRecording(
  audio: Note,
  media: Media,
  config: SpeechConfig,
  signal: AbortSignal,
  progress: (message: string) => void,
  restart = false,
  decode = decodeRecording,
  send = transcribeRemote,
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
      const base = endpoint(config.baseUrl),
        model = config.model.trim();
      if (!model)
        throw new Error("Choose a speech model in Speech connection.");
      if (media.blob.size > 50 * 1024 * 1024)
        throw new Error("Split recordings larger than 50 MB.");
      let job = await db.transcriptionJobs.get(audio.id);
      if (
        job &&
        !restart &&
        (job.mediaId !== media.id ||
          job.baseUrl !== base ||
          job.model !== model)
      )
        throw new Error(
          "The recording or speech connection changed. Start a new transcript to keep the previous result.",
        );
      if (job?.complete && !restart)
        throw new Error(
          "This transcript is complete. Open it in Library or start a new one.",
        );
      progress("Preparing audio on this device…");
      const samples = await decode(media.blob, signal);
      signal.throwIfAborted();
      const duration = samples.length / AUDIO_RATE;
      if (!duration) throw new Error("The recording contains no audio.");
      if (!job || restart) {
        const transcript = newNote({
          title: `${audio.title} — transcript`.slice(0, 300),
          kind: "transcript",
          course: audio.course,
          sourceUrl: audio.sourceUrl,
          body: `Recording: ${audio.title}\n\nMachine transcript. Review names and technical terms. Times mark recognition windows, not word alignment.\n`,
        });
        job = {
          audioId: audio.id,
          mediaId: media.id,
          transcriptId: transcript.id,
          baseUrl: base,
          model,
          nextSeconds: 0,
          duration,
          complete: false,
        };
        await db.transaction(
          "rw",
          [db.notes, db.transcriptionJobs],
          async () => {
            if (!(await db.notes.get(audio.id)))
              throw new Error("The recording was removed.");
            await db.notes.add(transcript);
            await db.transcriptionJobs.put(job!);
          },
        );
      }
      if (!job)
        throw new Error("The transcription checkpoint could not be created.");
      let checkpoint: TranscriptionJob = job;
      for (
        let start = checkpoint.nextSeconds;
        start < duration;
        start = checkpoint.nextSeconds
      ) {
        signal.throwIfAborted();
        const end = Math.min(start + AUDIO_CHUNK_SECONDS, duration);
        const before = await db.notes.get(checkpoint.transcriptId);
        if (!before)
          throw new Error(
            "The transcript was removed. Start a new transcript.",
          );
        progress(
          `Transcribing ${timeLabel(start)}–${timeLabel(end)} of ${timeLabel(duration)}. Completed sections are saved.`,
        );
        const timeout = AbortSignal.timeout(10 * 60 * 1000);
        const text = await send(
          base,
          model,
          wavFile(
            samples.slice(
              Math.round(start * AUDIO_RATE),
              Math.round(end * AUDIO_RATE),
            ),
          ),
          AbortSignal.any([signal, timeout]),
          credentials.key(SPEECH_ID, base),
        );
        signal.throwIfAborted();
        const body = `${before.body}\n\n## ${timeLabel(start)}–${timeLabel(end)}\n\n${text}`;
        if (body.length > 2_000_000)
          throw new Error(
            "Transcript exceeds two million characters. Split the recording.",
          );
        const next: TranscriptionJob = {
          ...checkpoint,
          nextSeconds: end,
          complete: end >= duration,
        };
        await db.transaction(
          "rw",
          [db.notes, db.transcriptionJobs],
          async () => {
            const current = await db.notes.get(checkpoint.transcriptId);
            if (
              !current ||
              current.body !== before.body ||
              !(await db.notes.get(audio.id))
            )
              throw new Error(
                "The transcript or recording changed in another window. The current section was not appended. Review it before resuming.",
              );
            await db.notes.update(current.id, { body, updatedAt: Date.now() });
            await db.transcriptionJobs.put(next);
          },
        );
        checkpoint = next;
      }
      return checkpoint.transcriptId;
    },
  );
}
