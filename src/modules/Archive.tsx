import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Copy, Download, Square, FolderDown, Upload } from "lucide-react";
import { db } from "../core/db";
import { download } from "../core/portable";
import { useApp } from "../ui/context";
import { PageTitle, Field, Empty } from "../ui/shared";
import { courseIdFrom } from "../archive/source";
import {
  runCollection,
  stopCollection,
  collectionActive,
} from "../archive/runner";
import { hasNativeArchive } from "../archive/native";
import { safeSourceUrl } from "../archive/model";
import { materialCounts, materialSummary } from "../archive/titles";
import { importCollection } from "../archive/import";
import { discoverAndSaveCourse } from "../archive/save";
import { buildReportPrompt, promptZip } from "../archive/prompt";
import { studyCache } from "../study/catalog";
import { courseOptions } from "../study/course-labels";
import { syncCourses } from "./StudySyncStatus";
import {
  desktopCollectionSupported,
  desktopCollectionActive,
  desktopTask,
  discoverDesktopCourse,
  stopDesktopCollection,
} from "../archive/desktop-client";
import { isDesktop } from "../core/desktop-browser";
import {
  CollectionPrerequisite,
  CollectionUnavailable,
} from "../ui/CollectionAccess";

export function Archive() {
  const { run, notify } = useApp();
  const notes = useLiveQuery(() => db.notes.toArray()) ?? [];
  const catalog =
    useLiveQuery(() => studyCache.courses.orderBy("title").toArray()) ?? [];
  const catalogStatus = useLiveQuery(() => studyCache.status.get("courses"));
  const [loadingCourses, setLoadingCourses] = useState(false);
  const [courseQuery, setCourseQuery] = useState("");
  const archives =
    useLiveQuery(() =>
      db.courseArchives.orderBy("updatedAt").reverse().toArray(),
    ) ?? [];
  const runs = useLiveQuery(() => db.studyRuns.toArray()) ?? [];
  const [selected, setSelected] = useState(""),
    [course, setCourse] = useState(""),
    [reading, setReading] = useState(false),
    [status, setStatus] = useState(""),
    [error, setError] = useState(""),
    [report, setReport] = useState(""),
    [exclude, setExclude] = useState<string[]>([]);
  const abort = useRef<AbortController | null>(null),
    upload = useRef<HTMLInputElement>(null);
  const archive = archives.find((a) => a.id === selected) ?? archives[0];
  const job = useLiveQuery(
    () => (archive ? db.archiveJobs.get(archive.id) : undefined),
    [archive?.id],
  );
  const [desktop, setDesktop] = useState(false);
  const [platformChecked, setPlatformChecked] = useState(!isDesktop());
  const [desktopRunning, setDesktopRunning] = useState(false);
  useEffect(() => {
    void Promise.resolve(desktopCollectionSupported()).then((supported) => {
      setDesktop(!!supported);
      setPlatformChecked(true);
    });
  }, []);
  const native = hasNativeArchive() || desktop;
  const active =
    !!archive &&
    (collectionActive(archive.id) ||
      desktopCollectionActive(archive.id, archive.courseId) ||
      (desktop && desktopRunning));
  useEffect(() => () => abort.current?.abort(), []);
  const courses = [
    ...new Map([
      ...runs.map(
        (r) =>
          [
            r.plan.course.split("/").pop()!,
            {
              id: r.plan.course.split("/").pop()!,
              title:
                r.plan.courseTitle ||
                `Course ${r.plan.course.split("/").pop()}`,
            },
          ] as const,
      ),
      ...catalog.map((c) => [c.id, c] as const),
    ]).values(),
  ].sort((a, b) => a.title.localeCompare(b.title, "ja"));
  const filteredCourses = courseOptions(courses, courseQuery);
  // Filtering must never clear a course the user has already selected.
  const selectedCourse = courseOptions(courses).find(
    (item) => course === `https://www.nnn.ed.nico/courses/${item.id}`,
  );
  const visibleCourses =
    selectedCourse &&
    !filteredCourses.some((item) => item.id === selectedCourse.id)
      ? [
          { ...selectedCourse, label: `${selectedCourse.label} · selected` },
          ...filteredCourses,
        ]
      : filteredCourses;
  const reports =
    archive?.items.filter(
      (i) => i.kind === "report" && i.selected && i.text.trim(),
    ) ?? [];
  const reportId = reports.some((i) => i.id === report)
    ? report
    : reports[0]?.id;
  const bundle = useMemo(() => {
    if (!archive || !reportId) return undefined;
    const current = {
      ...archive,
      items: archive.items.map((i) => ({
        ...i,
        text: notes.find((n) => n.id === i.noteId)?.body ?? i.text,
      })),
    };
    return buildReportPrompt(current, reportId, exclude);
  }, [archive, reportId, exclude, notes]);
  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The action could not finish.");
    }
  };
  const saveSelection = async (id: string, value: boolean) => {
    if (!archive || active) return;
    await db.courseArchives.update(archive.id, {
      items: archive.items.map((i) =>
        i.id === id ? { ...i, selected: value } : i,
      ),
      updatedAt: Date.now(),
    });
  };
  return (
    <>
      <PageTitle
        title="Course collection"
        description="Keep completed lectures, materials and report instructions together."
        action={
          <button
            className="button primary"
            onClick={() => upload.current?.click()}
          >
            <Upload size={16} />
            Import collection
          </button>
        }
      />
      <input
        ref={upload}
        type="file"
        hidden
        accept=".json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file)
            void act(async () => {
              const data = await importCollection(file);
              setSelected(data.id);
              notify(
                "Collection imported. Text is also available in Library. Original files stay on the source computer.",
              );
            });
        }}
      />
      {desktop && <CollectionPrerequisite />}
      {isDesktop() && platformChecked && !native && (
        <CollectionUnavailable hasCollections={archives.length > 0} />
      )}
      {native ? (
        <section className="panel archive-picker">
          <h2>Choose a course</h2>
          <div className="button-row">
            <button
              type="button"
              className="button quiet"
              disabled={loadingCourses}
              onClick={() => {
                setLoadingCourses(true);
                void (
                  desktop ? desktopTask({ kind: "courses" }) : syncCourses()
                )
                  .catch(() => {})
                  .finally(() => setLoadingCourses(false));
              }}
            >
              {loadingCourses ? "Updating courses…" : "Refresh courses"}
            </button>
            {catalogStatus?.error && (
              <span className="form-error" role="status">
                {catalogStatus.error} Saved courses and links remain available.
              </span>
            )}
          </div>
          <Field label="Search courses">
            <input
              type="search"
              value={courseQuery}
              onChange={(e) => setCourseQuery(e.target.value)}
              placeholder="Name, term, or course ID"
            />
          </Field>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (reading) return;
              setReading(true);
              abort.current = new AbortController();
              void act(async () => {
                const id = courseIdFrom(course);
                const saved = await (
                  desktop ? discoverDesktopCourse : discoverAndSaveCourse
                )(id, abort.current!.signal, setStatus, archive?.id);
                setSelected(saved.id);
                setStatus(
                  `${saved.items.length} sources found in chapters with completed videos. Review the selection below.`,
                );
              }).finally(() => setReading(false));
            }}
          >
            <div className="form-row">
              <Field label="ZEN Study course">
                <select
                  disabled={reading || active}
                  value={course}
                  onChange={(e) => setCourse(e.target.value)}
                >
                  <option value="">Choose a course or paste its link</option>
                  {visibleCourses.map((c) => (
                    <option
                      key={c.id}
                      value={`https://www.nnn.ed.nico/courses/${c.id}`}
                    >
                      {c.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="ZEN Study course link">
                <input
                  disabled={reading || active}
                  value={course}
                  onChange={(e) => setCourse(e.target.value)}
                  placeholder="https://www.nnn.ed.nico/courses/…"
                />
              </Field>
            </div>
            <div className="button-row">
              <button
                className="button secondary"
                disabled={reading || active || !course.trim() || !native}
              >
                {" "}
                {reading ? "Reading course…" : "Find completed materials"}
              </button>
              {reading && (
                <button
                  type="button"
                  className="button quiet"
                  onClick={() => abort.current?.abort()}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
          {status && (
            <p role="status" className="small">
              {status}
            </p>
          )}
        </section>
      ) : (
        !archives.length &&
        !isDesktop() && (
          <p className="notice">
            Import a collection exported from the Zenrich desktop app to read
            your sources and prepare report prompts on this device.
          </p>
        )
      )}
      {archives.length > 1 && (
        <Field label="Saved collection">
          <select
            value={archive?.id ?? ""}
            disabled={active}
            onChange={(e) => {
              setSelected(e.target.value);
              setExclude([]);
              setReport("");
            }}
          >
            {archives.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title} · {new Date(a.createdAt).toLocaleDateString()}
              </option>
            ))}
          </select>
        </Field>
      )}
      {!archive ? (
        <Empty
          icon={FolderDown}
          title="Your completed courses, ready to reuse."
        >
          {native
            ? "Choose a course to find its completed videos and associated materials. Nothing is played or submitted."
            : "Use Import collection to open the text exported from your desktop."}
        </Empty>
      ) : (
        <>
          <section
            className="panel archive-runbar"
            aria-label="Collection progress"
          >
            <div className="archive-runbar-main">
              <h2>{archive.title}</h2>
              {native && (
                <p className="run-state">
                  <span
                    className={
                      "badge" + (active || job?.status === "done" ? " ok" : "")
                    }
                  >
                    {active
                      ? "Running"
                      : job?.status === "paused"
                        ? "Paused"
                        : job?.status === "done"
                          ? "Finished"
                          : "Ready to start"}
                  </span>
                </p>
              )}
              <p role="status">
                {native
                  ? job?.message || "Review the sources, then start collection."
                  : "Saved text is ready. Choose a report below to prepare its prompt."}
              </p>
              <div
                className="meter"
                role="progressbar"
                aria-label="Selected sources collected"
                aria-valuemin={0}
                aria-valuemax={archive.items.filter((i) => i.selected).length}
                aria-valuenow={
                  archive.items.filter((i) => i.selected && i.status === "done")
                    .length
                }
              >
                <span
                  style={{
                    width: `${
                      (100 *
                        archive.items.filter(
                          (i) => i.selected && i.status === "done",
                        ).length) /
                      Math.max(
                        1,
                        archive.items.filter((i) => i.selected).length,
                      )
                    }%`,
                  }}
                />
              </div>
              <p className="muted small">
                {
                  archive.items.filter((i) => i.selected && i.status === "done")
                    .length
                }{" "}
                of {archive.items.filter((i) => i.selected).length} selected
                sources collected
                {job?.resumeAt
                  ? ` · Retry after ${new Date(job.resumeAt).toLocaleString()}`
                  : ""}
              </p>
            </div>
            {native && (
              <div className="button-row">
                <button
                  className="button primary"
                  disabled={
                    active ||
                    reading ||
                    !native ||
                    !archive.items.some(
                      (i) => i.selected && i.status !== "done",
                    )
                  }
                  onClick={() => {
                    if (!desktop) {
                      void act(() => runCollection(archive.id));
                      return;
                    }
                    setDesktopRunning(true);
                    void act(() =>
                      desktopTask({ kind: "collect", id: archive.id }),
                    ).finally(() => setDesktopRunning(false));
                  }}
                >
                  {active ? "Collecting…" : job ? "Resume" : "Start collection"}
                </button>
                {active && (
                  <button
                    className="button danger secondary"
                    onClick={() =>
                      desktop
                        ? void stopDesktopCollection().catch(() =>
                            setError("Collection could not be stopped."),
                          )
                        : stopCollection(archive.id)
                    }
                  >
                    <Square size={15} />
                    Stop
                  </button>
                )}
              </div>
            )}
          </section>
          {native && (
            <p className="footnote">
              Keep this workspace open. Files and recognition stay on this
              computer. First use prepares the local models automatically.
            </p>
          )}
          <details className="archive-sources" open={native && !job}>
            <summary>Sources · {archive.items.length}</summary>
            <Field label="Collection name">
              <input
                value={archive.title}
                maxLength={500}
                disabled={active}
                onChange={(e) =>
                  void run(() =>
                    db.courseArchives.update(archive.id, {
                      title: e.target.value,
                      updatedAt: Date.now(),
                    }),
                  )
                }
              />
            </Field>
            <div className="button-row">
              <button
                className="button quiet"
                disabled={active}
                onClick={() =>
                  void run(() =>
                    db.courseArchives.update(archive.id, {
                      items: archive.items.map((i) => ({
                        ...i,
                        selected: i.status !== "missing",
                      })),
                      updatedAt: Date.now(),
                    }),
                  )
                }
              >
                Select accessible sources
              </button>
              <button
                className="button quiet"
                disabled={active}
                onClick={() =>
                  void run(() =>
                    db.courseArchives.update(archive.id, {
                      items: archive.items.map((i) => ({
                        ...i,
                        selected: false,
                      })),
                      updatedAt: Date.now(),
                    }),
                  )
                }
              >
                Clear selection
              </button>
            </div>
            <label className="archive-option">
              <input
                type="checkbox"
                checked={archive.keepVideo}
                disabled={active}
                onChange={(e) =>
                  void run(() =>
                    db.courseArchives.update(archive.id, {
                      keepVideo: e.target.checked,
                    }),
                  )
                }
              />
              Keep downloaded video as well as extracted audio
            </label>
            {archive.chapters
              .filter((c) => archive.items.some((i) => i.chapterId === c.id))
              .map((c) => (
                <section key={c.id} className="archive-chapter">
                  <h3>{c.title}</h3>
                  {archive.items
                    .filter((i) => i.chapterId === c.id)
                    .sort((a, b) => a.order - b.order)
                    .map((i) => (
                      <label key={i.id} className="archive-source">
                        <input
                          type="checkbox"
                          checked={i.selected}
                          disabled={active}
                          onChange={(e) =>
                            void run(() =>
                              saveSelection(i.id, e.target.checked),
                            )
                          }
                        />
                        <span>
                          <strong>{i.title}</strong>
                          <small>
                            {i.kind} · {i.status}
                            {i.text
                              ? ` · ${i.text.length.toLocaleString()} characters`
                              : ""}
                          </small>
                          {i.kind === "audio" &&
                            materialSummary(
                              materialCounts(archive.items, i.id),
                            ) && (
                              <small className="archive-material-count">
                                {materialSummary(
                                  materialCounts(archive.items, i.id),
                                )}
                              </small>
                            )}
                          {i.error && (
                            <span className="form-error">{i.error}</span>
                          )}
                        </span>
                      </label>
                    ))}
                </section>
              ))}
          </details>
          <section className="panel archive-prompts">
            <div className="section-heading">
              <h2>Report prompt</h2>
              <span className="badge">No AI request</span>
            </div>
            {!bundle ? (
              <p>
                Report instructions will appear here when they have been
                collected.
              </p>
            ) : (
              <>
                <Field label="Report assignment">
                  <select
                    value={reportId}
                    onChange={(e) => setReport(e.target.value)}
                  >
                    {reports.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.chapterTitle} · {i.title}
                      </option>
                    ))}
                  </select>
                </Field>
                <p>
                  The complete assignment and selected source text are combined
                  in course order. Review the result, then copy it to the AI you
                  choose.
                </p>
                {!!bundle.missing.length && (
                  <p className="notice">
                    {bundle.missing.length}{" "}
                    {bundle.missing.length === 1 ? "source is" : "sources are"}{" "}
                    missing or incomplete. They are listed in the prompt.
                  </p>
                )}
                <details>
                  <summary>
                    Choose prompt sources · {bundle.sourceIds.length} included
                  </summary>
                  {archive.items
                    .filter((i) => i.kind !== "report" && i.selected)
                    .map((i) => (
                      <label className="archive-source" key={i.id}>
                        <input
                          type="checkbox"
                          checked={!exclude.includes(i.id)}
                          onChange={(e) =>
                            setExclude(
                              e.target.checked
                                ? exclude.filter((x) => x !== i.id)
                                : [...exclude, i.id],
                            )
                          }
                        />
                        <span>
                          {i.chapterTitle} / {i.title}
                        </span>
                      </label>
                    ))}
                </details>
                <div className="button-row">
                  <button
                    className="button primary"
                    onClick={() =>
                      void act(async () => {
                        await navigator.clipboard.writeText(bundle.text);
                        notify("Full prompt copied.");
                      })
                    }
                  >
                    <Copy size={16} />
                    Copy prompt
                  </button>
                  <button
                    className="button secondary"
                    onClick={() =>
                      void run(() =>
                        download(
                          "zenrich-report-prompt.md",
                          bundle.text,
                          "text/markdown",
                        ),
                      )
                    }
                  >
                    <Download size={16} />
                    Save Markdown
                  </button>
                  {bundle.parts.length > 1 && (
                    <button
                      className="button secondary"
                      onClick={() =>
                        void run(() =>
                          download(
                            "zenrich-report-prompt.zip",
                            promptZip(bundle).buffer as ArrayBuffer,
                            "application/zip",
                          ),
                        )
                      }
                    >
                      Save split files
                    </button>
                  )}
                </div>
                <details className="request-preview">
                  <summary>
                    Preview full prompt · {bundle.text.length.toLocaleString()}{" "}
                    characters
                  </summary>
                  <pre>{bundle.text}</pre>
                </details>
              </>
            )}
          </section>
          <div className="button-row">
            <button
              className="button secondary"
              onClick={() =>
                void run(() =>
                  download(
                    "zenrich-course-collection.json",
                    JSON.stringify(
                      {
                        ...archive,
                        items: archive.items.map((i) => ({
                          ...i,
                          files: [],
                          noteId: undefined,
                          sourceUrl: safeSourceUrl(i.sourceUrl),
                          text:
                            notes.find((n) => n.id === i.noteId)?.body ??
                            i.text,
                        })),
                      },
                      null,
                      2,
                    ),
                    "application/json",
                  ),
                )
              }
            >
              <Download size={16} />
              Export collection text
            </button>
            <span className="muted small">
              For another device. Original audio and documents remain on this
              computer.
            </span>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </>
  );
}
