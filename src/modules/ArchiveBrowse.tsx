import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Archive as ArchiveIcon,
  Download,
  ListChecks,
  Search,
} from "lucide-react";
import { db } from "../core/db";
import { useApp } from "../ui/context";
import { Empty, PageTitle, Message } from "../ui/shared";
import { safeSourceUrl } from "../archive/model";
import { materialCounts, materialSummary } from "../archive/titles";
import { SourceSummary } from "../ui/Summary";
import { useHeld } from "../ai/runs";
import { ExportCourses } from "../ui/ExportCourses";

function SummarizeButton({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button className="button quiet" aria-expanded={open} onClick={onToggle}>
      <ListChecks size={16} />
      Summarize
    </button>
  );
}

/** Browse saved course text and personal work without starting a collection. */
export function ArchiveBrowse() {
  const { go, run } = useApp();
  const [query, setQuery] = useState("");
  const [exporting, setExporting] = useState(false);
  // One summary is open at a time: a course material or an archived page.
  const [summary, setSummary] = useHeld("archive-summary", "");
  const toggle = (key: string) => setSummary(summary === key ? "" : key);
  const courses = useLiveQuery(() =>
    db.courseArchives.orderBy("updatedAt").reverse().toArray(),
  );
  const notes = useLiveQuery(() => db.notes.toArray());
  const tasks = useLiveQuery(() => db.tasks.toArray());
  const cards = useLiveQuery(() => db.cards.toArray());
  if (!courses || !notes || !tasks || !cards)
    return (
      <div className="skeleton" aria-busy="true">
        Loading your archive…
      </div>
    );
  const needle = query.trim().toLocaleLowerCase();
  const matches = (...values: (string | undefined)[]) =>
    !needle || values.some((v) => v?.toLocaleLowerCase().includes(needle));
  const archivedNotes = notes.filter(
    (n) => n.archivedAt !== undefined && matches(n.title, n.course, n.body),
  );
  const archivedTasks = tasks.filter(
    (t) => t.archivedAt !== undefined && matches(t.title, t.course, t.due),
  );
  const archivedCards = cards.filter(
    (c) => c.archivedAt !== undefined && matches(c.front, c.back, c.course),
  );
  const visibleCourses = courses.flatMap((course) => {
    const items = [...course.items]
      .sort((a, b) => a.order - b.order)
      .filter((item) => {
        const body = notes.find((n) => n.id === item.noteId)?.body ?? item.text;
        return matches(course.title, item.chapterTitle, item.title, body);
      });
    return items.length || matches(course.title) ? [{ course, items }] : [];
  });
  const hasResults =
    visibleCourses.length +
      archivedNotes.length +
      archivedTasks.length +
      archivedCards.length >
    0;
  return (
    <>
      <PageTitle
        title="Archive"
        description="Browse saved course materials and restore archived work."
        action={
          hasResults && (
            <div className="button-row">
              <button
                className="button secondary"
                onClick={() => setExporting(true)}
              >
                <Download size={16} />
                Export courses
              </button>
              <button
                className="button secondary"
                onClick={() => go("collect")}
              >
                Collect courses
              </button>
            </div>
          )
        }
      />
      {exporting && <ExportCourses onClose={() => setExporting(false)} />}
      <label className="search-field archive-search">
        <Search size={18} />
        <input
          aria-label="Search archive"
          placeholder="Search courses, materials, and archived work"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {!hasResults ? (
        <section className="panel">
          <Empty
            icon={ArchiveIcon}
            title={
              needle ? "No matching archive items" : "Nothing archived yet"
            }
            action={
              !needle && (
                <button
                  className="button primary"
                  onClick={() => go("collect")}
                >
                  Collect courses
                </button>
              )
            }
          >
            {needle
              ? "Try another search."
              : "Collect a course or archive a page, task, or review card to find it here."}
          </Empty>
        </section>
      ) : (
        <>
          {visibleCourses.length > 0 && (
            <section
              className="archive-browse-section"
              aria-labelledby="archive-courses"
            >
              <h2 id="archive-courses">Course materials</h2>
              <p className="muted small">
                Collected text is stored here. Original files remain on the
                computer where they were collected; availability is not checked
                here.
              </p>
              {visibleCourses.map(({ course, items }) => {
                const chapters = [
                  ...new Map(
                    items.map((item) => [item.chapterId, item.chapterTitle]),
                  ).entries(),
                ];
                return (
                  <details
                    className="panel archive-browse-course"
                    key={course.id}
                  >
                    <summary>
                      {course.title} · {items.length} materials
                      <span className="muted small">
                        {" "}
                        ·{" "}
                        {
                          course.items.filter((i) => i.status === "done").length
                        }{" "}
                        of {course.items.length} saved
                      </span>
                    </summary>
                    {chapters.map(([chapterId, chapterTitle]) => (
                      <section key={chapterId}>
                        <h3>{chapterTitle}</h3>
                        {items
                          .filter((item) => item.chapterId === chapterId)
                          .sort((a, b) => a.order - b.order)
                          .map((item) => {
                            const note = notes.find(
                              (n) => n.id === item.noteId,
                            );
                            const text = note?.body ?? item.text;
                            const source = safeSourceUrl(item.sourceUrl);
                            const attached =
                              item.kind === "audio"
                                ? materialSummary(
                                    materialCounts(course.items, item.id),
                                  )
                                : "";
                            return (
                              <details
                                key={item.id}
                                className="archive-browse-material"
                              >
                                <summary>
                                  {item.title}{" "}
                                  <span className="muted small">
                                    · {item.kind} · {item.status}
                                  </span>
                                </summary>
                                {attached && (
                                  <p className="small archive-material-count">
                                    {attached}
                                  </p>
                                )}
                                <p className="muted small">
                                  {item.files.length
                                    ? `${item.files.length} original file reference${item.files.length === 1 ? "" : "s"} recorded on the collection computer.`
                                    : "No original files included in this collection."}
                                </p>
                                {item.warning && (
                                  <Message tone="quiet" text={item.warning} />
                                )}
                                {item.error && <Message text={item.error} />}
                                {text ? (
                                  <div
                                    style={{
                                      whiteSpace: "pre-wrap",
                                      overflowWrap: "anywhere",
                                    }}
                                  >
                                    {text}
                                  </div>
                                ) : (
                                  <p className="muted">
                                    No saved text for this material.
                                  </p>
                                )}
                                {(text || source) && (
                                  <div className="button-row archive-material-actions">
                                    {text && (
                                      <SummarizeButton
                                        open={summary === `item-${item.id}`}
                                        onToggle={() =>
                                          toggle(`item-${item.id}`)
                                        }
                                      />
                                    )}
                                    {source && (
                                      <a
                                        href={source}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        Open in ZEN Study
                                      </a>
                                    )}
                                  </div>
                                )}
                                {text && summary === `item-${item.id}` && (
                                  <SourceSummary
                                    source={{
                                      id: note?.id ?? item.id,
                                      title: item.title,
                                      body: text,
                                      sourceUrl: source || undefined,
                                    }}
                                    course={note?.course || course.title}
                                    heading="Summarize this material"
                                    empty="This material has no saved text."
                                    onClose={() => setSummary("")}
                                  />
                                )}
                              </details>
                            );
                          })}
                      </section>
                    ))}
                    {!items.length && (
                      <p>No saved materials in this collection.</p>
                    )}
                  </details>
                );
              })}
            </section>
          )}
          {archivedNotes.length + archivedTasks.length + archivedCards.length >
            0 && (
            <section
              className="archive-browse-section"
              aria-labelledby="archive-work"
            >
              <h2 id="archive-work">Archived work</h2>
              <div className="panel archive-work-panel">
                {archivedNotes.map((n) => (
                  <div className="collection-row" key={`note-${n.id}`}>
                    <div>
                      <strong>{n.title}</strong>
                      <small>Page · {n.course || "Unsorted"}</small>
                      <details>
                        <summary>Read page</summary>
                        <div
                          style={{
                            whiteSpace: "pre-wrap",
                            overflowWrap: "anywhere",
                          }}
                        >
                          {n.body || "No content."}
                        </div>
                      </details>
                      {summary === `note-${n.id}` && (
                        <SourceSummary
                          source={n}
                          course={n.course}
                          onClose={() => setSummary("")}
                        />
                      )}
                    </div>
                    {n.body.trim() && (
                      <SummarizeButton
                        open={summary === `note-${n.id}`}
                        onToggle={() => toggle(`note-${n.id}`)}
                      />
                    )}
                    <button
                      className="button secondary"
                      onClick={() =>
                        void run(
                          () =>
                            db.notes.update(n.id, { archivedAt: undefined }),
                          "Page restored to Library.",
                        )
                      }
                    >
                      Restore
                    </button>
                  </div>
                ))}
                {archivedTasks.map((t) => (
                  <div className="collection-row" key={`task-${t.id}`}>
                    <div>
                      <strong>{t.title}</strong>
                      <small>
                        Task · {t.course || "Personal"}
                        {t.due ? ` · ${t.due}` : ""}
                      </small>
                    </div>
                    <button
                      className="button secondary"
                      onClick={() =>
                        void run(
                          () =>
                            db.tasks.update(t.id, { archivedAt: undefined }),
                          "Task restored to Planner.",
                        )
                      }
                    >
                      Restore
                    </button>
                  </div>
                ))}
                {archivedCards.map((c) => (
                  <div className="collection-row" key={`card-${c.id}`}>
                    <div>
                      <strong>{c.front}</strong>
                      <small>Review card · {c.course || "Personal"}</small>
                      <details>
                        <summary>Answer</summary>
                        <p>{c.back}</p>
                      </details>
                    </div>
                    <button
                      className="button secondary"
                      onClick={() =>
                        void run(
                          () =>
                            db.cards.update(c.id, { archivedAt: undefined }),
                          "Card restored to Review.",
                        )
                      }
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
}
