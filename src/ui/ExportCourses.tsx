import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Square } from "lucide-react";
import { useApp } from "./context";
import { Dialog, Message, useDialogAction } from "./shared";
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
import { saveFile, writeSaved } from "../core/portable";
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
  const [unchecked, setUnchecked] = useState("");
  const [progress, setProgress] = useState("");
  const stop = useRef<AbortController | null>(null);
  useEffect(() => {
    void run(async () => {
      const found = await readCourses();
      setCourses(found);
      const files = layOut(found).held;
      const saved = await heldSizes(files).catch((e: Error) => {
        setUnchecked(e.message);
        return files.map(() => 0);
      });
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
        const zip = await zipCourses(plan, include.audio);
        const target = await saveFile(
          `Zenrich export ${localDate()}.zip`,
          zip.buffer as ArrayBuffer,
          "application/zip",
        );
        if (!target) return;
        const wanted = plan.held.filter(
          (f) => include[f.kind] && total(f.kind),
        );
        const files = wanted.filter((f) => sizes?.get(`${f.folder}/${f.file}`));
        // Most videos are deleted on purpose once their audio is saved.
        let missing = wanted.filter(
          (f) => f.kind !== "video" && !files.includes(f),
        ).length;
        if (files.length && typeof target === "string") {
          const added = await addHeldFiles(
            target,
            files,
            controller.signal,
            setProgress,
          );
          if (added.lost)
            await writeSaved(target, zip).catch((e) => {
              throw new Error(
                `The zip is damaged and could not be written again. Export it once more. ${e instanceof Error ? e.message : e}`,
              );
            });
          missing += added.missing;
          const part = added.files
            ? ` and ${added.files.toLocaleString()} of ${files.length.toLocaleString()} files`
            : "";
          if (added.stopped) {
            notify(
              `Stopped. The zip holds all texts${part || " but no added files"}.`,
            );
            return;
          }
          if (added.error)
            throw new Error(
              `The zip was saved with all texts${part}, but ${part ? "the rest" : "its files"} could not be added. ${added.error}`,
            );
        }
        notify(
          unchecked
            ? "Export saved, but without the files kept on this computer."
            : missing
              ? `Export saved. ${missing.toLocaleString()} ${missing === 1 ? "file was no longer on this computer and is" : "files were no longer on this computer and are"} not in it.`
              : "Export saved.",
        );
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
              {unchecked && (
                <Message
                  role="alert"
                  text={`The files kept on this computer could not be checked, so they cannot be included now. ${unchecked}`}
                />
              )}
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
                        {n
                          ? size(n)
                          : unchecked
                            ? "Could not be checked."
                            : sizes
                              ? none
                              : "Checking the size…"}
                      </small>
                    </span>
                  </label>
                );
              })}
            </fieldset>
            <p className="muted small">
              Zenrich saves each confirmation test it answers from version
              0.6.40 on. Earlier tests are not in the zip.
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
