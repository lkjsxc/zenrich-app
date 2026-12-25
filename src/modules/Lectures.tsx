import { useState, useRef, useEffect } from "react";
import {
  AudioLines,
  Upload,
  Square,
  FileText,
  Download,
  Layers3,
  ListChecks,
} from "lucide-react";
import { useLiveQuery } from "dexie-react-hooks";
import { useApp } from "../ui/context";
import { PageTitle, Empty, Field } from "../ui/shared";
import { DocumentImport } from "../ui/DocumentImport";
import { hasNativeArchive } from "../archive/native";
import { transcribeLocally } from "../archive/audio";
import { desktopTask } from "../archive/desktop-client";
import { isDesktop } from "../core/desktop-browser";
import { SpeechConnection } from "../ui/SpeechConnection";
import { db, newNote } from "../core/db";
import { withWorkspaceImport } from "../core/workspace-import";
import { download } from "../core/portable";
import { timeLabel } from "../core/audio";
import {
  transcribeRecording,
  DEFAULT_SPEECH,
  SPEECH_ID,
} from "../ai/transcription";
import { credentials } from "../ai/credentials";
import { keyLabel, useKeyState } from "../ai/useCredentials";
import { makeCardsFrom } from "../ui/review/model";
import { SourceSummary } from "../ui/Summary";
// The lecture in use, kept for this session so returning from Review (after
// "Make cards") lands on the same lecture.
let lastLecture = "";
export function Lectures() {
  const { notes, run, settings, notify, openInLibrary, go } = useApp();
  const [selected, choose] = useState(() =>
      notes.some((n) => n.id === lastLecture && n.kind === "lecture")
        ? lastLecture
        : "",
    ),
    [status, setStatus] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [mediaUrl, setMediaUrl] = useState(""),
    [course, setCourse] = useState(""),
    [sourceUrl, setSourceUrl] = useState(""),
    [summary, setSummary] = useState(false);
  const setSelected = (id: string) => {
    lastLecture = id;
    choose(id);
    setSummary(false);
  };
  const upload = useRef<HTMLInputElement>(null),
    player = useRef<HTMLAudioElement>(null),
    abort = useRef<AbortController | null>(null),
    active = useRef(false);
  const lectures = notes.filter((n) => n.kind === "lecture"),
    note = lectures.find((n) => n.id === selected);
  const media = useLiveQuery(
    () => (note?.mediaId ? db.media.get(note.mediaId) : undefined),
    [note?.mediaId],
  );
  const job = useLiveQuery(
    () => (selected ? db.transcriptionJobs.get(selected) : undefined),
    [selected],
  );
  const transcript = notes.find((n) => n.id === job?.transcriptId);
  const config = settings.speech ?? DEFAULT_SPEECH,
    keyState = useKeyState(SPEECH_ID, config.baseUrl);
  // The desktop app and desktop Edge both reach the bundled local helper.
  const automatic =
    (hasNativeArchive() || isDesktop()) &&
    ["localhost", "127.0.0.1"].includes(new URL(config.baseUrl).hostname);
  const ready =
    automatic ||
    (!!settings.speech &&
      !["Loading", "Re-enter key", "Storage unavailable"].includes(keyState));
  useEffect(() => {
    if (!selected && lectures.length) setSelected(lectures[0].id);
  }, [selected, lectures]);
  useEffect(() => {
    setCourse(note?.course ?? "");
    setSourceUrl(note?.sourceUrl ?? "");
    setError("");
    setStatus("");
  }, [note?.id]);
  useEffect(() => {
    if (!media) {
      setMediaUrl("");
      return;
    }
    const url = URL.createObjectURL(
      new Blob([media.blob], { type: media.type }),
    );
    setMediaUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [media]);
  useEffect(() => {
    const invalidate = credentials.onInvalidate((id) => {
      if (id === SPEECH_ID) abort.current?.abort();
    });
    return () => {
      invalidate();
      abort.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!busy) return;
    const before = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [busy]);
  async function work(fn: () => Promise<unknown>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    abort.current = new AbortController();
    try {
      await fn();
    } catch (e) {
      setError(
        abort.current.signal.aborted
          ? "Stopped. Completed sections remain saved; choose Continue transcription to resume."
          : e instanceof Error
            ? e.message
            : "The job failed. Review the connection and try again.",
      );
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  async function transcribe(restart = false) {
    if (!note || !media) return;
    const saved = {
      ...note,
      course: course.trim(),
      sourceUrl: sourceUrl.trim(),
    };
    await db.notes.update(note.id, {
      course: saved.course,
      sourceUrl: saved.sourceUrl,
      updatedAt: Date.now(),
    });
    if (automatic && isDesktop())
      await desktopTask(
        { kind: "transcribe", note: note.id, restart },
        abort.current!.signal,
        setStatus,
      );
    else if (automatic)
      await transcribeLocally(
        saved,
        media,
        abort.current!.signal,
        setStatus,
        restart,
      );
    else
      await transcribeRecording(
        saved,
        media,
        config,
        abort.current!.signal,
        setStatus,
        restart,
      );
    setStatus("Transcript saved. Review it in Library, or export it below.");
  }
  return (
    <>
      <PageTitle
        title="Transcripts"
        description="Turn recordings and documents into searchable text in your Library."
      />
      <input
        ref={upload}
        type="file"
        hidden
        accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac,.webm"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f)
            void run(async () => {
              await withWorkspaceImport(async () => {
                if (f.size > 50 * 1024 * 1024)
                  throw new Error(
                    "Choose audio smaller than 50 MB. Split longer recordings first.",
                  );
                const id = crypto.randomUUID(),
                  n = newNote({
                    title: f.name.slice(0, 300),
                    kind: "lecture",
                    mediaId: id,
                    course,
                  });
                await db.transaction("rw", [db.media, db.notes], async () => {
                  await db.media.add({
                    id,
                    name: f.name,
                    type: f.type || "audio/wav",
                    blob: f,
                  });
                  await db.notes.add(n);
                });
                setSelected(n.id);
              });
            }, "Audio saved on this device. Nothing was sent.");
          e.target.value = "";
        }}
      />
      <div className="section-toolbar">
        <button
          className="button primary"
          disabled={busy}
          onClick={() => upload.current?.click()}
        >
          <Upload size={16} />
          Import audio
        </button>
        <DocumentImport
          key={selected}
          defaultCourse={course}
          onImported={(n) => {
            notify("Text saved to Library.");
            openInLibrary(n.id);
          }}
        />
      </div>
      <section className="panel transcription-workspace">
        <div className="panel-heading">
          <h2>Audio transcription</h2>
          {!automatic && <span className="badge">{keyLabel(keyState)}</span>}
        </div>
        <div className="transcription-body">
          {automatic && (
            <p className="notice">
              Transcription runs on this computer with Qwen3-ASR. No account or
              key is needed. The first transcript downloads about 1 GB of speech
              models.
            </p>
          )}
          <SpeechConnection disabled={busy} />
          {!lectures.length ? (
            <Empty icon={AudioLines} title="Start with a recording.">
              Import WAV, MP3, M4A or another audio format your browser can
              play. Up to 50 MB and one hour per recording. Importing alone
              never sends audio.
            </Empty>
          ) : (
            <>
              <Field label="Your recording">
                <select
                  value={selected}
                  disabled={busy}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  <option value="">Choose a recording</option>
                  {lectures.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title}
                    </option>
                  ))}
                </select>
              </Field>
              {note && media && (
                <>
                  <audio
                    ref={player}
                    src={mediaUrl}
                    controls
                    preload="metadata"
                  />
                  <p className="muted small">
                    {(media.blob.size / 1024 / 1024).toFixed(1)} MB · stored on
                    this device
                  </p>
                  <div className="form-row">
                    <Field label="Course or area">
                      <input
                        maxLength={200}
                        disabled={busy}
                        value={course}
                        onChange={(e) => setCourse(e.target.value)}
                        onBlur={() =>
                          void run(() =>
                            db.notes.update(note.id, {
                              course: course.trim(),
                              updatedAt: Date.now(),
                            }),
                          )
                        }
                        placeholder="Match the course name used on your documents"
                      />
                    </Field>
                    <Field label="Source link (optional)">
                      <input
                        type="url"
                        maxLength={2000}
                        disabled={busy}
                        value={sourceUrl}
                        onChange={(e) => setSourceUrl(e.target.value)}
                        onBlur={() =>
                          void run(() =>
                            db.notes.update(note.id, {
                              sourceUrl: sourceUrl.trim(),
                              updatedAt: Date.now(),
                            }),
                          )
                        }
                        placeholder="https://…"
                      />
                    </Field>
                  </div>
                  <p className="speech-destination">
                    Audio is sent only when you start, to{" "}
                    <strong>{config.baseUrl}</strong> using{" "}
                    <strong>{config.model}</strong>. Completed sections are
                    saved about every two minutes of audio. Keep this page open.
                  </p>
                  {!ready && (
                    <p className="muted small">
                      Save a speech connection above before starting.
                    </p>
                  )}
                  <div className="button-row">
                    <button
                      className="button primary"
                      disabled={busy || !ready || job?.complete}
                      onClick={() => void work(() => transcribe())}
                    >
                      <FileText size={16} />
                      {job && !job.complete
                        ? "Continue transcription"
                        : job?.complete
                          ? "Transcript complete"
                          : "Transcribe audio"}
                    </button>
                    {job && (
                      <button
                        className="button secondary"
                        disabled={busy || !ready}
                        onClick={() => void work(() => transcribe(true))}
                      >
                        Start new transcript
                      </button>
                    )}
                    {busy && (
                      <button
                        className="button danger"
                        onClick={() => {
                          abort.current?.abort();
                        }}
                      >
                        <Square size={15} />
                        Stop
                      </button>
                    )}
                  </div>
                  {job && (
                    <p className="small">
                      {job.complete ? "Complete" : "Saved progress"} ·{" "}
                      {timeLabel(job.nextSeconds)} / {timeLabel(job.duration)}.
                      Starting a new transcript keeps the previous text.
                    </p>
                  )}
                  {transcript && (
                    <section className="transcript-preview">
                      <div className="section-heading">
                        <h3>{transcript.title}</h3>
                        <div className="button-row">
                          <button
                            className="button quiet"
                            disabled={busy}
                            onClick={() => openInLibrary(transcript.id)}
                          >
                            Edit in Library
                          </button>
                          <button
                            className="button quiet"
                            aria-expanded={summary}
                            disabled={
                              busy || !job?.complete || !transcript.body.trim()
                            }
                            title={
                              job?.complete
                                ? undefined
                                : "Finish the transcript first."
                            }
                            onClick={() => setSummary(!summary)}
                          >
                            <ListChecks size={15} />
                            Summarize
                          </button>
                          {settings.modules.includes("review") && (
                            <button
                              className="button quiet"
                              disabled={busy || !transcript.body.trim()}
                              onClick={() => {
                                makeCardsFrom({
                                  place: "lectures",
                                  page: transcript.id,
                                });
                                go("review");
                              }}
                            >
                              <Layers3 size={15} />
                              Make cards
                            </button>
                          )}
                          <button
                            className="button quiet"
                            onClick={() =>
                              void run(() =>
                                download(
                                  transcript.title.replace(
                                    /[^\p{L}\p{N} -]/gu,
                                    "_",
                                  ) + ".md",
                                  transcript.body,
                                  "text/markdown",
                                ),
                              )
                            }
                          >
                            <Download size={15} />
                            Export text
                          </button>
                        </div>
                      </div>
                      {summary && job?.complete && (
                        <SourceSummary
                          key={transcript.id}
                          source={transcript}
                          course={transcript.course}
                          heading="Summarize this transcript"
                          empty="This transcript has no text yet."
                          onClose={() => setSummary(false)}
                        />
                      )}
                      <pre>{transcript.body}</pre>
                    </section>
                  )}
                </>
              )}
            </>
          )}
          {status && (
            <p role="status" className="job-status">
              {status}
            </p>
          )}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
        </div>
      </section>
      <p className="footnote">
        Audio transcripts and extracted documents are saved to Library. Use the
        same course name to find them together, then select both as sources in
        AI assistant. OCR and recognition can make mistakes; check the original.
      </p>
    </>
  );
}
