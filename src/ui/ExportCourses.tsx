import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Square } from "lucide-react";
import { useApp } from "./context";
import { Dialog, useDialogAction } from "./shared";
import {
  courseSummary,
  layOut,
  readCourses,
  zipCourses,
  type CourseData,
  type FileKind,
} from "../core/course-export";
import { addHeldFiles, heldSizes } from "../core/export-files";
import { isDesktop } from "../core/desktop-browser";
import { saveFile } from "../core/portable";
import { localDate } from "../core/domain";

const size = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : `${Math.max(1, Math.round(n / 1e6)).toLocaleString()} MB`;

/** Choose courses and save everything Zenrich holds for them as one zip. */
export function ExportCourses({ onClose }: { onClose: () => void }) {
  const { notify } = useApp();
  const { run, error } = useDialogAction();
  const [courses, setCourses] = useState<CourseData[]>();
  const [off, setOff] = useState<string[]>([]);
  const [include, setInclude] = useState({
    original: true,
    audio: false,
    video: false,
  });
  const [sizes, setSizes] = useState<Map<string, number>>();
  const [progress, setProgress] = useState("");
  const stop = useRef<AbortController | null>(null);
  useEffect(() => {
    void run(async () => {
      const found = await readCourses();
      setCourses(found);
      const files = layOut(found).held;
      const saved = await heldSizes(files).catch(() => files.map(() => 0));
      setSizes(
        new Map(files.map((f, i) => [`${f.folder}/${f.file}`, saved[i]])),
      );
    });
    return () => stop.current?.abort();
  }, []);
  const chosen = useMemo(
    () => (courses ?? []).filter((c) => !off.includes(c.title)),
    [courses, off],
  );
  const plan = useMemo(() => layOut(chosen), [chosen]);
  const total = (kind: FileKind) =>
    plan.held
      .filter((f) => f.kind === kind)
      .reduce((n, f) => n + (sizes?.get(`${f.folder}/${f.file}`) ?? 0), 0) +
    (kind === "audio" ? plan.media.reduce((n, m) => n + m.blob.size, 0) : 0);
  const kinds: { kind: FileKind; name: string; none: string }[] = [
    {
      kind: "original",
      name: "Original files (PDFs, pictures, pages)",
      none: isDesktop()
        ? "None are saved on this computer."
        : "Only the desktop app keeps them.",
    },
    {
      kind: "audio",
      name: "Audio recordings",
      none: isDesktop()
        ? "None are saved on this computer."
        : "Only the desktop app keeps lecture audio.",
    },
    {
      kind: "video",
      name: "Videos",
      none: "None are saved. Zenrich deletes a video once it has the audio, unless Keep downloaded video is on for the course.",
    },
  ];
  const busy = !!progress;
  const save = () =>
    run(async () => {
      const controller = new AbortController();
      stop.current = controller;
      setProgress("Writing texts…");
      try {
        const target = await saveFile(
          `Zenrich export ${localDate()}.zip`,
          (await zipCourses(plan, include.audio)).buffer as ArrayBuffer,
          "application/zip",
        );
        if (!target) return;
        const files = plan.held.filter(
          (f) => include[f.kind] && sizes?.get(`${f.folder}/${f.file}`),
        );
        if (files.length && target !== true)
          try {
            await addHeldFiles(target, files, controller.signal, setProgress);
          } catch (e) {
            if (controller.signal.aborted) {
              notify("Stopped. The zip holds the texts but no added files.");
              return;
            }
            throw new Error(
              `The zip was saved with all texts, but its files could not be added. ${(e as Error).message}`,
            );
          }
        notify("Export saved.");
        onClose();
      } finally {
        stop.current = null;
        setProgress("");
      }
    });
  return (
    <Dialog title="Export courses" error={error} onClose={onClose}>
      <div className="export-courses">
        <p className="muted small">
          One zip with every transcript, material text, confirmation test,
          Library page, review card and deadline of the courses you choose. It
          opens without Zenrich, is saved only on this device and is not
          encrypted.
        </p>
        {!courses ? (
          <p aria-busy="true">Reading your courses…</p>
        ) : !courses.length ? (
          <p>There is nothing to export yet. Collect a course first.</p>
        ) : (
          <>
            <fieldset disabled={busy}>
              <legend>
                Courses
                {courses.length > 1 && (
                  <button
                    type="button"
                    className="text-link"
                    onClick={() =>
                      setOff(off.length ? [] : courses.map((c) => c.title))
                    }
                  >
                    {off.length ? "Choose all" : "Choose none"}
                  </button>
                )}
              </legend>
              <div className="export-list">
                {courses.map((c) => (
                  <label key={c.title} className="source-row">
                    <input
                      type="checkbox"
                      checked={!off.includes(c.title)}
                      onChange={(e) =>
                        setOff(
                          e.target.checked
                            ? off.filter((t) => t !== c.title)
                            : [...off, c.title],
                        )
                      }
                    />
                    <span>
                      <strong>{c.title}</strong>
                      <small>{courseSummary(c) || "Nothing saved yet"}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset disabled={busy}>
              <legend>Also include</legend>
              {kinds.map(({ kind, name, none }) => {
                const n = total(kind);
                return (
                  <label key={kind} className="source-row">
                    <input
                      type="checkbox"
                      disabled={!n}
                      checked={!!n && include[kind]}
                      onChange={(e) =>
                        setInclude({ ...include, [kind]: e.target.checked })
                      }
                    />
                    <span>
                      <strong>{name}</strong>
                      <small>
                        {n ? size(n) : sizes ? none : "Checking the size…"}
                      </small>
                    </span>
                  </label>
                );
              })}
            </fieldset>
            <p className="muted small">
              Zenrich saves each confirmation test it answers from version
              0.6.39 on. Earlier tests are not in the zip.
            </p>
          </>
        )}
        <div className="dialog-actions">
          {busy && (
            <p role="status" className="small export-progress">
              {progress}
            </p>
          )}
          <button type="button" className="button quiet" onClick={onClose}>
            {busy ? "Stop and close" : "Cancel"}
          </button>
          {busy ? (
            <button
              type="button"
              className="button secondary"
              onClick={() => stop.current?.abort()}
            >
              <Square size={14} />
              Stop
            </button>
          ) : (
            <button
              type="button"
              className="button primary"
              disabled={!chosen.length || !sizes}
              onClick={save}
            >
              <Download size={16} />
              Export zip
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
