import { useEffect, useId, useRef, useState } from "react";
import { Upload } from "lucide-react";
import {
  DOCUMENT_ACCEPT,
  importDocument,
  type DocumentOptions,
} from "../core/documents";
import type { Note } from "../core/schema";
import { Field } from "./shared";
export function DocumentImport({
  onImported,
  defaultCourse = "",
}: {
  onImported: (note: Note) => void;
  defaultCourse?: string;
}) {
  const [open, setOpen] = useState(false),
    [file, setFile] = useState<File>(),
    [course, setCourse] = useState(defaultCourse),
    [url, setUrl] = useState(""),
    [mode, setMode] = useState<DocumentOptions["ocr"]>("auto"),
    [language, setLanguage] = useState<"jpn+eng" | "eng">("jpn+eng"),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState(""),
    [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const formId = useId();
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => setCourse(defaultCourse), [defaultCourse]);
  return (
    <section className="document-import">
      <button
        className="button secondary"
        aria-expanded={open}
        aria-controls={formId}
        onClick={() => setOpen(!open)}
        disabled={busy}
      >
        <Upload size={16} />
        Import document or image
      </button>
      {open && (
        <form
          id={formId}
          className="panel import-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!file || busy) return;
            setBusy(true);
            setError("");
            controller.current = new AbortController();
            try {
              const note = await importDocument(file, {
                course,
                sourceUrl: url,
                ocr: mode,
                language,
                signal: controller.current.signal,
                progress: setStatus,
              });
              setStatus(
                "Text saved to Library. Review OCR before relying on it.",
              );
              onImported(note);
            } catch (e) {
              setError(
                controller.current.signal.aborted
                  ? "Import cancelled. No partial document was saved."
                  : e instanceof Error
                    ? e.message
                    : "Import failed. Try a smaller file.",
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <h2>Extract text from materials</h2>
          <p className="muted">
            Import a PDF, Office document, OpenDocument, HTML, image, text or
            subtitle file. Complete text is saved to Library. Japanese and
            English OCR runs on this device; files are never uploaded.
          </p>
          <fieldset disabled={busy}>
            <Field
              label="Document or image"
              hint="Up to 50 MB. All pages, slides and sheets are read; unreadable or oversized files stop with an explanation."
            >
              <input
                type="file"
                required
                accept={DOCUMENT_ACCEPT}
                onChange={(e) => {
                  setFile(e.target.files?.[0]);
                  setStatus("");
                  setError("");
                }}
              />
            </Field>
            <div className="form-row">
              <Field label="Course or area">
                <input
                  value={course}
                  maxLength={200}
                  onChange={(e) => setCourse(e.target.value)}
                  placeholder="Use the same course name as your recording"
                />
              </Field>
              <Field label="Source link (optional)">
                <input
                  type="url"
                  value={url}
                  maxLength={2000}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://…"
                />
              </Field>
            </div>
            <details className="advanced">
              <summary>Reading options and supported formats</summary>
              <div className="form-row">
                <Field label="PDF reading mode">
                  <select
                    value={mode}
                    onChange={(e) =>
                      setMode(e.target.value as DocumentOptions["ocr"])
                    }
                  >
                    <option value="auto">
                      Text + OCR for pages with images
                    </option>
                    <option value="always">OCR every page</option>
                    <option value="never">Embedded text only</option>
                  </select>
                </Field>
                <Field label="OCR language">
                  <select
                    value={language}
                    onChange={(e) =>
                      setLanguage(e.target.value as typeof language)
                    }
                  >
                    <option value="jpn+eng">Japanese + English</option>
                    <option value="eng">English</option>
                  </select>
                </Field>
              </div>
              <p className="footnote">
                PDF, DOCX, PPTX, XLSX, ODT, ODP, ODS, HTML, PNG, JPEG, GIF, SVG,
                WebP, BMP, text and subtitles. Self-contained HTML can include
                inline images; external attachments need Study collection or
                separate imports. Old DOC/PPT/XLS, RTF and TIFF files need
                conversion to PDF.
              </p>
            </details>
            <p className="footnote">
              Review extracted text against the original. Tables, handwriting,
              formulas and machine recognition may need correction. Spreadsheet
              text uses stored values, without recalculating formulas.
            </p>
            <button className="button primary" disabled={!file}>
              Extract text & save
            </button>
          </fieldset>
          {busy && (
            <button
              type="button"
              className="button quiet"
              onClick={() => controller.current?.abort()}
            >
              Cancel import
            </button>
          )}
          {status && (
            <p role="status" className="small">
              {status}
            </p>
          )}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
