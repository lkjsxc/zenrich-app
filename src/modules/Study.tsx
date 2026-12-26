import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowRight, ArrowUpRight, Square } from "lucide-react";
import { useApp } from "../ui/context";
import { PageTitle, Field } from "../ui/shared";
import { Connections, ConnectionSummary } from "../ui/Connections";
import { db, updateSettings } from "../core/db";
import { safeUrl } from "../core/domain";
import { disableStudy, isExtension, useStudySession } from "../study/session";
import { isDesktop } from "../core/desktop-browser";
import { stopSavedRun } from "../study/desktop";
import { RunQuizzes, RunTranscripts } from "../ui/StudyPanel";
import { openStudyChapter, openUniversity } from "../ui/browser-state";
import { STUDY_HOME, STUDY_ORIGIN } from "../core/browser-tabs";
import { pictureUrl } from "../ai/pictures";
import type { ProviderProfile, RunRecord } from "../study/model";
import {
  chooseRun,
  runTitle,
  chapterTitle,
  failedQuizzes,
  materialTitle,
  runState,
  runNext,
} from "../study/presentation";
export function Study() {
  const { settings, notes, run, go } = useApp(),
    session = useStudySession(),
    desktop = isDesktop();
  const [error, setError] = useState("");
  const selected = settings.studyExtraNoteIds ?? [];
  const profiles: ProviderProfile[] = [
    { id: "primary", label: "Primary connection", provider: settings.provider },
    ...(settings.studyProviders ?? []),
  ];
  const runs = useLiveQuery(() =>
    db.studyRuns.orderBy("updatedAt").reverse().toArray(),
  );
  const saved = chooseRun(runs ?? [], settings.studyRunId),
    current = session.armed && session.record ? session.record : saved;
  const shownPictures = current?.checkpoint.context?.pictures ?? [];
  const hasCurrentContextError =
    !!current?.checkpoint.context?.error &&
    current.checkpoint.message === current.checkpoint.context.error;
  const chapterHref = current
    ? STUDY_ORIGIN + current.checkpoint.chapter
    : STUDY_HOME;
  const continueInBrowser = () =>
    void run(async () => {
      await (current
        ? openStudyChapter(chapterHref)
        : openUniversity(STUDY_HOME));
      go("browser");
    });
  const primary = profiles[0];
  return (
    <>
      <PageTitle
        title="Study"
        description={
          desktop
            ? "Zenrich plays your course in the Browser and keeps your place."
            : "Pick up your course where you stopped."
        }
      />
      <div className="study-layout">
        <div className="study-main">
          <section
            className="panel study-current"
            aria-labelledby="current-study"
          >
            {runs === undefined ? (
              <div className="skeleton" aria-busy="true">
                Loading saved progress…
              </div>
            ) : current ? (
              <>
                <p className="eyebrow">{runTitle(current)}</p>
                <h2 id="current-study" className="chapter-title">
                  {chapterTitle(current)}
                </h2>
                <p className="material-title">
                  {materialTitle(current)}
                  <span className="badge">{runState(current)}</span>
                </p>
                <div
                  className="notice study-feedback"
                  role={hasCurrentContextError ? "alert" : "status"}
                >
                  <p className={hasCurrentContextError ? "inline-error" : ""}>
                    {current.checkpoint.message}
                  </p>
                  <p className="study-next">
                    {desktop
                      ? desktopNext(current)
                      : runNext(current, session.armed)}
                  </p>
                </div>
              </>
            ) : (
              <>
                <h2 id="current-study">Nothing saved yet</h2>
                <p className="study-next">
                  {desktop
                    ? "Open a chapter on ZEN Study and choose Study beside the page."
                    : "Open a chapter on ZEN Study. Zenrich suggests the first unfinished material and remembers your place."}
                </p>
              </>
            )}
            <div className="button-row study-actions">
              {desktop ? (
                <button className="button primary" onClick={continueInBrowser}>
                  {current ? "Continue in Browser" : "Open ZEN Study"}
                  <ArrowRight size={16} />
                </button>
              ) : (
                <a
                  className="button primary"
                  href={chapterHref}
                  target="_blank"
                  rel="noreferrer"
                >
                  {current ? "Open saved chapter" : "Open ZEN Study"}
                  <ArrowUpRight size={15} />
                </a>
              )}
              {(session.armed ||
                ((isExtension() || isDesktop()) &&
                  current &&
                  ["running", "waiting"].includes(current.status))) && (
                <button
                  className="button danger secondary"
                  onClick={() =>
                    void (
                      isDesktop() && current
                        ? stopSavedRun(current.id)
                        : disableStudy(current?.id)
                    ).catch((e) => setError(String(e)))
                  }
                >
                  <Square size={15} />
                  Stop
                </button>
              )}
            </div>
            {!!current?.checkpoint.resumeAt && (
              <p className="small muted">
                {session.armed ? "Next check: " : "Retry after: "}
                <time
                  dateTime={new Date(current.checkpoint.resumeAt).toISOString()}
                >
                  {new Date(current.checkpoint.resumeAt).toLocaleString()}
                </time>
              </p>
            )}
            {!isExtension() && !isDesktop() && (
              <p className="small muted">
                Automatic playback runs in the Zenrich desktop app. Here you can
                check your position and open the chapter.
              </p>
            )}
            {isExtension() && (
              <p className="small muted">
                Keep the ZEN Study tab open. You can switch tabs or close this
                workspace; Pause and Stop remain available in the Study panel.
                After a browser restart or computer sleep, resume explicitly.
              </p>
            )}
            {current && (
              <details className="study-details">
                <summary>Progress details</summary>
                <ul className="plain-list">
                  <li>
                    {current.checkpoint.completed} videos &amp; quizzes
                    processed
                  </li>
                  <li>
                    {current.checkpoint.skipped} skipped because they were
                    already complete
                  </li>
                  <li>
                    {current.checkpoint.attempts} AI answers requested so far
                  </li>
                </ul>
                <p className="small muted">
                  Saved {new Date(current.updatedAt).toLocaleString()}. Opening
                  this workspace never resumes a run.
                </p>
              </details>
            )}
            {!desktop &&
              session.status &&
              session.status !== current?.checkpoint.message && (
                <p className="small muted" role="status">
                  {session.status}
                </p>
              )}
            {error && (
              <p role="alert" className="inline-error">
                {error}
              </p>
            )}
          </section>
          {!!current && failedQuizzes(current).length > 0 && (
            <section className="panel reports">
              <h2>Quizzes to redo yourself</h2>
              <p className="muted small">
                The AI could not answer, so Zenrich picked a choice and it was
                wrong. Zenrich will not submit these again.
              </p>
              <ul className="report-list">
                {failedQuizzes(current).map((n) => (
                  <li key={n.url}>
                    <a
                      href={STUDY_ORIGIN + n.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {n.title}
                      <ArrowUpRight size={14} />
                    </a>
                    <span className="badge">Not passed</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!!current?.checkpoint.reports.length && (
            <section className="panel reports">
              <h2>Reports to submit yourself</h2>
              <ul className="report-list">
                {current.checkpoint.reports.map((r, i) => (
                  <li key={i}>
                    <a
                      href={"https://www.nnn.ed.nico" + r.chapter}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {r.title}
                      <ArrowUpRight size={14} />
                    </a>
                    <span className="badge">Unsubmitted</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <aside className="study-side">
          {desktop && (
            <section className="panel side-card">
              <h2>Quizzes</h2>
              <RunQuizzes />
            </section>
          )}
          {desktop && (
            <section className="panel side-card">
              <h2>Transcripts</h2>
              <RunTranscripts />
            </section>
          )}
          {/* The desktop Quizzes card shows the same connection. */}
          {!desktop && (
            <section className="panel side-card">
              <h2>AI connection</h2>
              <ConnectionSummary profile={primary} />
              <details>
                <summary>Manage connections</summary>
                <Connections />
              </details>
            </section>
          )}
          {!!runs && runs.length > 1 && (
            <section className="panel side-card saved-runs">
              <h2>Saved positions</h2>
              <Field label="Continue from">
                <select
                  value={saved?.id ?? ""}
                  disabled={session.armed}
                  onChange={(e) =>
                    void run(() =>
                      updateSettings({ studyRunId: e.target.value }),
                    )
                  }
                >
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {runTitle(r)} · {chapterTitle(r)} ·{" "}
                      {new Date(r.updatedAt).toLocaleDateString()}
                    </option>
                  ))}
                </select>
              </Field>
            </section>
          )}
          {desktop && (
            <section className="panel side-card">
              <h2>How it works</h2>
              <ul className="study-how">
                <li>
                  Videos play in order at normal speed, with ZEN Study&rsquo;s
                  own controls.
                </li>
                <li>
                  Short quizzes are answered from the preceding lecture, or it
                  stops so you answer them yourself.
                </li>
                <li>Reports are listed here and never submitted for you.</li>
                <li>
                  Keep the tab open in the Browser; the rest of Zenrich stays
                  usable.
                </li>
              </ul>
            </section>
          )}
          <section className="panel side-card">
            <h2>What is sent to the AI</h2>
            <p className="muted small">
              Quiz questions, the full preceding lecture transcript, its
              attached materials and the notes you pick below go to your Study
              connection; local AI keeps them on this computer. Missing text is
              transcribed and read on this computer before answering. Saved
              text, including Library edits, is reused. Answers can be wrong;
              review reports yourself.
            </p>
            <details>
              <summary>Add your own notes</summary>
              <Field label="Notes to send with questions">
                <select
                  multiple
                  value={selected}
                  disabled={session.armed}
                  onChange={(e) =>
                    void run(() =>
                      updateSettings({
                        studyExtraNoteIds: [...e.target.selectedOptions].map(
                          (o) => o.value,
                        ),
                      }),
                    )
                  }
                >
                  {notes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title}
                    </option>
                  ))}
                </select>
              </Field>
              {!notes.length && <p>Add materials in Library first.</p>}
            </details>
            <details>
              <summary>Lecture text and request preview</summary>
              <p
                className={
                  current?.checkpoint.context?.error ? "inline-error" : ""
                }
              >
                {current?.checkpoint.context?.status === "preparing"
                  ? "Preparing lecture text…"
                  : current?.checkpoint.context?.error ||
                    "The preceding lecture and its attached materials are included automatically."}
              </p>
              <ul className="study-source-list">
                {current?.checkpoint.context?.sources.map((source, index) => (
                  <li key={source.id}>
                    <strong>
                      [S{index + 1}] {source.title}
                    </strong>
                    <small>Source ID: {source.id}</small>
                    {safeUrl(source.url) && (
                      <a
                        className="text-link"
                        href={safeUrl(source.url)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open source <ArrowUpRight size={14} />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
              <p className="footnote">
                Most recent prepared request
                {current?.checkpoint.context?.prompt
                  ? ` · ${current.checkpoint.context.prompt.length.toLocaleString()} characters`
                  : ""}
                {shownPictures.length
                  ? ` · ${shownPictures.length} ${shownPictures.length === 1 ? "picture" : "pictures"}`
                  : ""}
                . No source text is silently shortened. If sources are missing
                or exceed a connection’s source budget, Study pauses for review.
              </p>
              <pre
                className="request-text"
                tabIndex={0}
                role="region"
                aria-label="Most recent Study request"
              >
                {current?.checkpoint.context?.prompt ||
                  "No request prepared yet."}
              </pre>
              {shownPictures.map((picture, i) => (
                <figure key={i} className="request-picture">
                  <img src={pictureUrl(picture)} alt="" />
                  <figcaption>{picture.at}</figcaption>
                </figure>
              ))}
            </details>
          </section>
        </aside>
      </div>
    </>
  );
}

/** The next step for a saved run in the desktop app. */
function desktopNext(run: RunRecord) {
  if (run.status === "done")
    return "Review your unsubmitted reports on ZEN Study. The university determines course completion.";
  if (/face|認証|authentication/i.test(run.checkpoint.message))
    return "Complete the official authentication on the page, then resume.";
  if (["running", "waiting"].includes(run.status))
    return "Keep its tab open in the Browser. Pause and Stop are in the Study panel beside the page.";
  return "Continue in Browser, then choose Resume saved run.";
}
