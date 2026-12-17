import { useEffect, useState } from "react";
import { Pause, Play, RefreshCw, Square } from "lucide-react";
import type { UniversityBrowserView } from "../core/desktop-browser";
import {
  follower,
  haltDesktopRun,
  inspectTab,
  resumeDesktopRun,
  selectTab,
  setRunQuizzes,
  setRunTranscripts,
  startDesktopRun,
  stopSavedRun,
  useDesktopStudy,
  useTranscriptFollower,
} from "../study/desktop";
import { useApp } from "./context";
import { ConnectionSummary } from "./Connections";
import { chapterTitle, materialTitle, runState } from "../study/presentation";

const text = (e: unknown, fallback: string) =>
  typeof e === "string" ? e : e instanceof Error ? e.message : fallback;

/**
 * Study beside the university page: start, resume, pause or stop a run that
 * plays the chapter's videos and answers its short quizzes in this tab. The run itself belongs to the
 * workspace (study/desktop.ts), so closing this panel does not stop it.
 */
export function StudyPanel({ view }: { view: UniversityBrowserView }) {
  const study = useDesktopStudy();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scope, setScope] = useState<"chapter" | "course">("course");
  const [start, setStart] = useState(0);
  const elsewhere = study.active && study.label !== view.label;
  const page = study.label === view.label ? study.page : undefined;
  const record = study.record;
  const here = !!record && !!page && page.course === record.plan.course;

  const read = async (refresh = false) => {
    if (view.loading || elsewhere) return;
    try {
      const info = refresh
        ? await inspectTab(view.label)
        : await selectTab(view.label);
      const first = info.items.find((item) => !item.complete);
      setStart(first?.index ?? 0);
      setError("");
    } catch (e) {
      setError(text(e, "Could not read this page."));
    }
  };
  useEffect(() => {
    if (!study.active) void read();
    // Read again when this tab shows another page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.label, view.address, view.loading]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(text(e, "Study could not continue."));
    } finally {
      setBusy(false);
    }
  };

  const items = page?.items ?? [];
  const counts =
    record &&
    `${record.checkpoint.completed} processed · ${record.checkpoint.skipped} already complete`;

  return (
    <div className="helper-study">
      <p className="small muted helper-intro">
        {study.quizzes
          ? "Plays this chapter’s videos in order, answers its short quizzes and keeps your place."
          : "Plays this chapter’s videos in order and keeps your place."}
      </p>
      {elsewhere && (
        <p className="small" role="status">
          Study is running in another tab. Pause it there first.
        </p>
      )}
      {record && (
        <section className="study-run" aria-label="Saved run">
          <p className="study-run-state">
            <span className="badge">{runState(record)}</span>
          </p>
          <h3>{chapterTitle(record)}</h3>
          <p className="small">{materialTitle(record)}</p>
          <p className="small muted">{counts}</p>
          <p className="study-run-message" role="status">
            {record.checkpoint.message}
          </p>
          <div className="browser-save-actions">
            {study.active ? (
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => void act(() => haltDesktopRun(false))}
              >
                <Pause size={16} aria-hidden="true" />
                Pause
              </button>
            ) : (
              record.status !== "done" && (
                <button
                  type="button"
                  className="button primary"
                  disabled={busy || !here || view.loading || elsewhere}
                  title={here ? undefined : "Open the saved course in this tab"}
                  onClick={() =>
                    void act(() => resumeDesktopRun(view.label, record.id))
                  }
                >
                  <Play size={16} aria-hidden="true" />
                  Resume saved run
                </button>
              )
            )}
            {!["done", "stopped"].includes(record.status) && (
              <button
                type="button"
                className="button quiet"
                disabled={busy || elsewhere}
                onClick={() => void act(() => stopSavedRun(record.id))}
              >
                <Square size={16} aria-hidden="true" />
                Stop
              </button>
            )}
          </div>
          {record.checkpoint.reports.length > 0 && (
            <details>
              <summary>
                Unsubmitted reports ({record.checkpoint.reports.length})
              </summary>
              <ul>
                {record.checkpoint.reports.map((r) => (
                  <li key={r.chapter + r.title}>{r.title}</li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
      <RunQuizzes />
      {!study.active && !elsewhere && (
        <details className="study-new" open={!record}>
          <summary>Start a new run</summary>
          {page?.chapter ? (
            <>
              <div className="field">
                <label htmlFor="study-scope">Continue until</label>
                <select
                  id="study-scope"
                  value={scope}
                  disabled={busy}
                  onChange={(e) =>
                    setScope(e.target.value as "chapter" | "course")
                  }
                >
                  <option value="course">End of this course</option>
                  <option value="chapter">End of this chapter</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="study-start">Start at</label>
                <select
                  id="study-start"
                  value={start}
                  disabled={busy || !items.length}
                  onChange={(e) => setStart(Number(e.target.value))}
                >
                  {items.map((item) => (
                    <option key={item.index} value={item.index}>
                      {item.index + 1}. {item.label}
                      {item.complete ? " · already complete" : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div className="browser-save-actions">
                <button
                  type="button"
                  className="button quiet"
                  disabled={busy || view.loading}
                  onClick={() => void read(true)}
                >
                  <RefreshCw size={16} aria-hidden="true" />
                  Refresh material list
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={busy || view.loading || !items.length}
                  onClick={() =>
                    void act(() =>
                      startDesktopRun(view.label, { scope, start }),
                    )
                  }
                >
                  <Play size={16} aria-hidden="true" />
                  Start new run
                </button>
              </div>
            </>
          ) : (
            <p className="small muted">
              Open a chapter&rsquo;s material list on ZEN Study to start.
            </p>
          )}
        </details>
      )}
      <p className="small muted helper-foot">
        {study.quizzes
          ? "An uncertain answer, a failed result or an unsupported question pauses the run for you. Reports are never submitted for you."
          : "Stops before each quiz so you can answer it, then Resume. Reports are never submitted for you."}
      </p>
      {(error || study.error) && (
        <p className="form-error" role="alert">
          {error || study.error}
        </p>
      )}
    </div>
  );
}

/**
 * "Answer quizzes with AI", shared by the Study panel and the desktop Study
 * page. A run takes the choice when it starts or resumes, so it is fixed
 * while one plays.
 */
export function RunQuizzes() {
  const study = useDesktopStudy();
  const { settings } = useApp();
  const [error, setError] = useState("");
  return (
    <section className="study-quizzes" aria-label="Quizzes">
      <label className="archive-option">
        <input
          type="checkbox"
          checked={study.quizzes}
          disabled={study.active}
          onChange={(e) =>
            void setRunQuizzes(e.target.checked).then(
              () => setError(""),
              (err) => setError(text(err, "Could not save this choice.")),
            )
          }
        />
        <span>
          Answer quizzes with AI
          <span className="small muted">
            {study.active
              ? "Fixed while the run plays; a change applies when you resume."
              : "Answers from the preceding lecture’s transcript and materials, then checks the answer once on the page."}
          </span>
        </span>
      </label>
      {study.quizzes && (
        <ConnectionSummary
          profile={{
            id: "primary",
            label: "Primary connection",
            provider: settings.provider,
          }}
        />
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * "Save transcripts as you go" and the background pass's state, shared by
 * the Study panel and the desktop Study page.
 */
export function RunTranscripts() {
  const study = useDesktopStudy();
  const transcripts = useTranscriptFollower();
  const { go } = useApp();
  const [error, setError] = useState("");
  return (
    <section className="study-transcripts" aria-label="Transcripts">
      <label className="archive-option">
        <input
          type="checkbox"
          checked={study.transcripts}
          onChange={(e) =>
            void setRunTranscripts(e.target.checked).then(
              () => setError(""),
              (err) => setError(text(err, "Could not save this choice.")),
            )
          }
        />
        <span>
          Save transcripts as you go
          <span className="small muted">
            Each finished lecture is transcribed on this computer and saved to
            Library. The first one downloads about 1&nbsp;GB of speech models.
          </span>
        </span>
      </label>
      {transcripts.running ? (
        <p className="small" role="status">
          {transcripts.progress || "Saving transcripts…"}
        </p>
      ) : transcripts.error ? (
        <p className="small" role="status">
          Transcripts paused: {transcripts.error}{" "}
          {transcripts.course && (
            <button
              type="button"
              className="link-button"
              onClick={() =>
                follower.request(
                  transcripts.course!,
                  study.active ? study.record?.id : undefined,
                )
              }
            >
              Retry
            </button>
          )}
        </p>
      ) : (
        transcripts.finishedAt && (
          <p className="small muted" role="status">
            Transcripts saved{" "}
            {new Date(transcripts.finishedAt).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
            .{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => go("archive")}
            >
              Open in Archive
            </button>
          </p>
        )
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
