import { Message } from "./shared";
import { useContext, useEffect, useRef, useState } from "react";
import { FileInput, LibraryBig } from "lucide-react";
import { DOCUMENT_EXTENSIONS } from "../core/document-formats";
import { importDocument } from "../core/documents";
import {
  browserDownloadRead,
  type SavedDownload,
} from "../core/desktop-browser";
import { AppContext } from "./context";

const extensions = new Set<string>(DOCUMENT_EXTENSIONS);

/** Whether Library can read this download (same formats as Import document). */
export function importableDownload(name: string): boolean {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return !!ext && extensions.has(ext);
}

type State =
  | { step: "idle" }
  | { step: "busy"; progress: string }
  | { step: "done"; noteId: string }
  | { step: "error"; message: string };

/**
 * Offered in the browser notice after a page saves a file: reads the file
 * from Downloads/Zenrich and saves its text to Library, like Import document.
 */
export function DownloadImport({
  download,
  address,
}: {
  download: SavedDownload;
  address: string;
}) {
  const app = useContext(AppContext);
  const [state, setState] = useState<State>({ step: "idle" });
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    setState({ step: "idle" });
    return () => controller.current?.abort();
  }, [download.id]);
  if (!importableDownload(download.name)) return null;
  if (state.step === "done")
    return (
      <span className="browser-notice-action">
        <span>Text saved to Library.</span>
        {app && (
          <button
            type="button"
            className="button quiet"
            onClick={() => app.openInLibrary(state.noteId)}
          >
            <LibraryBig size={16} aria-hidden="true" />
            Open in Library
          </button>
        )}
      </span>
    );
  const busy = state.step === "busy";
  return (
    <span className="browser-notice-action">
      {state.step === "error" && (
        <Message as="span" role="alert" text={state.message} />
      )}
      {busy && state.progress && (
        <span className="small muted">{state.progress}</span>
      )}
      <button
        type="button"
        className="button secondary"
        disabled={busy}
        aria-label={`Import into Library: ${download.name}`}
        onClick={() => {
          controller.current?.abort();
          const signal = (controller.current = new AbortController()).signal;
          setState({ step: "busy", progress: "" });
          void (async () => {
            try {
              const bytes = await browserDownloadRead(download.id);
              const file = new File([bytes], download.name);
              const note = await importDocument(file, {
                sourceUrl: address,
                signal,
                progress: (progress) =>
                  !signal.aborted && setState({ step: "busy", progress }),
              });
              if (!signal.aborted) setState({ step: "done", noteId: note.id });
            } catch (e) {
              if (signal.aborted) return;
              setState({
                step: "error",
                message:
                  typeof e === "string"
                    ? e
                    : e instanceof Error
                      ? e.message
                      : "Import failed. Open the file from Downloads/Zenrich and use Import document.",
              });
            }
          })();
        }}
      >
        <FileInput size={16} aria-hidden="true" />
        {busy ? "Importing…" : "Import into Library"}
      </button>
    </span>
  );
}
