import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  ArrowRight,
  Plus,
  Layers3,
  NotebookPen,
  CalendarDays,
  MonitorPlay,
} from "lucide-react";
import { useApp } from "../ui/context";
import { PageTitle } from "../ui/shared";
import { pendingTasks } from "../core/domain";
import { TaskEditor, TaskRow } from "./Planner";
import { newNote, db } from "../core/db";
import {
  chooseRun,
  runTitle,
  chapterTitle,
  chapterProgress,
  runState,
} from "../study/presentation";
import { isDesktop } from "../core/desktop-browser";
import { openStudyChapter, openUniversity } from "../ui/browser-state";
import { STUDY_HOME, STUDY_ORIGIN } from "../core/browser-tabs";
export function Today() {
  const { tasks, notes, cards, settings, go, run, openInLibrary } = useApp(),
    [adding, setAdding] = useState(false);
  const runs = useLiveQuery(() => db.studyRuns.toArray()),
    saved = chooseRun(runs ?? [], settings.studyRunId),
    progress = saved && chapterProgress(saved);
  const upcoming = pendingTasks(tasks).slice(0, 5),
    due = cards.filter((c) => c.due <= Date.now()).length;
  const enabled = (id: string) => settings.modules.includes(id);
  const desktop = isDesktop();
  const writeNote = () =>
    void run(async () => {
      const note = newNote();
      await db.notes.add(note);
      openInLibrary(note.id);
    });
  const fresh =
    runs !== undefined &&
    !saved &&
    !notes.length &&
    !tasks.length &&
    !cards.length;
  if (fresh)
    return (
      <>
        <PageTitle
          title="Welcome to Zenrich"
          description="Everything stays on this device. Start with one small thing."
        />
        <section className="panel first-step">
          {enabled("planner") ? (
            <>
              <CalendarDays size={28} />
              <h2>What is due next?</h2>
              <p>
                Add your next deadline or task. Today will then show what to do
                and when.
              </p>
              <button
                className="button primary"
                onClick={() => setAdding(true)}
              >
                <Plus size={16} />
                Add your first task
              </button>
            </>
          ) : (
            <>
              <NotebookPen size={28} />
              <h2>Where would you like to start?</h2>
              <p>Choose an action below, or customize your tools.</p>
            </>
          )}
          <div className="button-row small">
            {enabled("library") && (
              <>
                <button className="text-link inline" onClick={writeNote}>
                  write a note
                </button>
                <button
                  className="text-link inline"
                  onClick={() => go("library")}
                >
                  import a document in Library
                </button>
              </>
            )}
            {enabled("study") && (
              <button className="text-link inline" onClick={() => go("study")}>
                set up Study
              </button>
            )}
            <button className="text-link inline" onClick={() => go("toolkit")}>
              Customize tools
            </button>
          </div>
        </section>
        {enabled("planner") && adding && (
          <TaskEditor onClose={() => setAdding(false)} />
        )}
      </>
    );
  return (
    <>
      <PageTitle
        title="Today"
        description={new Date().toLocaleDateString("en", {
          weekday: "long",
          month: "long",
          day: "numeric",
        })}
      />
      {enabled("study") && (
        <section
          className="panel continue-study"
          aria-labelledby="continue-study"
        >
          <span className="continue-icon" aria-hidden="true">
            <MonitorPlay size={22} />
          </span>
          <div className="continue-body">
            {runs === undefined ? (
              <p aria-busy="true" className="muted">
                Loading saved progress…
              </p>
            ) : saved ? (
              <>
                <p className="eyebrow">{runTitle(saved)}</p>
                <h2 id="continue-study">{chapterTitle(saved)}</h2>
                {progress && (
                  <div className="continue-progress">
                    <div
                      className="meter"
                      role="img"
                      aria-label={`Chapter ${progress.at} of ${progress.of}`}
                    >
                      <span
                        style={{
                          width: `${Math.round((progress.at / progress.of) * 100)}%`,
                        }}
                      />
                    </div>
                    <span className="small muted" aria-hidden="true">
                      Chapter {progress.at} of {progress.of}
                    </span>
                  </div>
                )}
                <p className="continue-meta">
                  <span className="badge">{runState(saved)}</span>
                  <span className="muted">{saved.checkpoint.message}</span>
                </p>
              </>
            ) : (
              <>
                <p className="eyebrow">Study</p>
                <h2 id="continue-study">Pick up a course</h2>
                <p className="muted">
                  {desktop
                    ? "Open a chapter and choose Study beside the page. Zenrich plays the videos and keeps your place."
                    : "Connect Study to save your position across chapters and return here next time."}
                </p>
              </>
            )}
          </div>
          <button
            className="button primary"
            onClick={() =>
              desktop
                ? void run(async () => {
                    await (saved
                      ? openStudyChapter(
                          STUDY_ORIGIN + saved.checkpoint.chapter,
                        )
                      : openUniversity(STUDY_HOME));
                    go("browser");
                  })
                : go("study")
            }
          >
            {desktop
              ? saved
                ? "Continue in Browser"
                : "Open ZEN Study"
              : saved
                ? "Resume in Study"
                : "Set up Study"}
            <ArrowRight size={16} />
          </button>
        </section>
      )}
      {enabled("review") && due > 0 && (
        <button className="review-strip" onClick={() => go("review")}>
          <Layers3 size={20} />
          <span>
            <strong>
              {due} {due === 1 ? "card is" : "cards are"} ready to review
            </strong>
            <small>A few minutes now keeps them fresh.</small>
          </span>
          <ArrowRight size={16} />
        </button>
      )}
      <div className="overview-grid">
        {(enabled("planner") || upcoming.length > 0) && (
          <section className="panel">
            <div className="panel-heading">
              <h2>{enabled("planner") ? "Next up" : "Deadlines"}</h2>
              {enabled("planner") && (
                <button className="text-link" onClick={() => go("planner")}>
                  Planner
                  <ArrowRight size={15} />
                </button>
              )}
            </div>
            {upcoming.length ? (
              upcoming.map((t) => <TaskRow key={t.id} task={t} />)
            ) : (
              <div className="calm-empty">
                <span className="empty-mark" aria-hidden="true">
                  <CalendarDays size={20} />
                </span>
                <h3>No pending tasks</h3>
                <p>Add a task or sync deadlines from Study.</p>
              </div>
            )}
            {enabled("planner") && (
              <button className="text-link" onClick={() => setAdding(true)}>
                <Plus size={16} />
                Add task
              </button>
            )}
          </section>
        )}
        {enabled("library") && (
          <section className="panel">
            <div className="panel-heading">
              <h2>Recent pages</h2>
              <button className="text-link" onClick={() => go("library")}>
                Library
                <ArrowRight size={15} />
              </button>
            </div>
            {notes.length ? (
              notes.slice(0, 5).map((n) => (
                <button
                  className="note-preview"
                  key={n.id}
                  onClick={() => {
                    openInLibrary(n.id);
                  }}
                >
                  <NotebookPen size={18} />
                  <span>
                    <strong>{n.title}</strong>
                    <small>{n.course || n.kind}</small>
                  </span>
                  <ArrowRight size={15} />
                </button>
              ))
            ) : (
              <div className="calm-empty">
                <span className="empty-mark" aria-hidden="true">
                  <NotebookPen size={20} />
                </span>
                <h3>Your materials, together</h3>
                <p>
                  Create a note, import a document, or save a passage from
                  Study.
                </p>
              </div>
            )}
            <button className="text-link" onClick={writeNote}>
              <Plus size={16} />
              New note
            </button>
          </section>
        )}
      </div>
      {enabled("planner") && adding && (
        <TaskEditor onClose={() => setAdding(false)} />
      )}
    </>
  );
}
