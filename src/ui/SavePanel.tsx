import { useContext, useState } from "react";
import { Bookmark, LibraryBig, TextQuote } from "lucide-react";
import {
  browserCapture,
  type UniversityBrowserView,
} from "../core/desktop-browser";
import { siteOf } from "../core/browser-tabs";
import { saveCapture } from "../core/portable";
import { captureSchema, type Capture } from "../core/schema";
import { AppContext } from "./context";

type Mode = "passage" | "bookmark";
type State =
  | { step: "idle" }
  | { step: "busy"; mode: Mode }
  | { step: "done"; noteId: string; message: string }
  | { step: "error"; message: string };

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/**
 * "Save page" beside the university page: saves the selected passage or a
 * bookmark of the page to Library, optionally with a deadline. The desktop
 * app reads the page from an isolated world; the page never talks to Zenrich.
 */
export function SavePanel({ view }: { view: UniversityBrowserView }) {
  const app = useContext(AppContext);
  const [deadline, setDeadline] = useState("");
  const [state, setState] = useState<State>({ step: "idle" });
  const signIn = siteOf(view.address) === "sign-in";
  const unavailable = signIn
    ? "Sign-in pages are never saved. Save once the course page has opened."
    : view.loading
      ? "Wait for the page to finish loading."
      : "";
  const busy = state.step === "busy";

  const save = async (mode: Mode) => {
    setState({ step: "busy", mode });
    try {
      const page = await browserCapture(view.label);
      if (mode === "passage" && !page.text) {
        setState({
          step: "error",
          message:
            "Select a passage on the page first, then choose Save selected passage.",
        });
        return;
      }
      const capture: Capture = captureSchema.parse({
        format: "zenrich-capture",
        version: 1,
        title: page.title,
        text: mode === "passage" ? page.text : "",
        url: page.url,
        capturedAt: Date.now(),
        site: page.site,
        ...(page.mediaTime === undefined ? {} : { mediaTime: page.mediaTime }),
        ...(deadline ? { deadline } : {}),
      });
      const noteId = await saveCapture(capture);
      const parts = [
        mode === "passage"
          ? "Passage saved to Library"
          : "Bookmark saved to Library",
        capture.mediaTime === undefined
          ? ""
          : ` with playback position ${clock(capture.mediaTime)}`,
        capture.deadline ? ", and the deadline was added to your tasks." : ".",
      ];
      setDeadline("");
      setState({ step: "done", noteId, message: parts.join("") });
    } catch (e) {
      setState({
        step: "error",
        message:
          typeof e === "string"
            ? e
            : "Could not save this page. Try again in a moment.",
      });
    }
  };

  return (
    <div className="helper-save">
      <p className="small muted helper-intro">
        Select text on the page, then save it as a note. Or bookmark the page to
        come back to it. A video's playback position is saved too.
      </p>
      <div className="browser-save-actions">
        <button
          type="button"
          className="button primary"
          disabled={busy || !!unavailable}
          onClick={() => void save("passage")}
        >
          <TextQuote size={16} aria-hidden="true" />
          {state.step === "busy" && state.mode === "passage"
            ? "Saving…"
            : "Save selected passage"}
        </button>
        <button
          type="button"
          className="button secondary"
          disabled={busy || !!unavailable}
          onClick={() => void save("bookmark")}
        >
          <Bookmark size={16} aria-hidden="true" />
          {state.step === "busy" && state.mode === "bookmark"
            ? "Saving…"
            : "Bookmark this page"}
        </button>
      </div>
      <div className="field">
        <label htmlFor="browser-save-deadline">Deadline (optional)</label>
        <input
          id="browser-save-deadline"
          type="date"
          value={deadline}
          disabled={busy}
          onChange={(e) => setDeadline(e.target.value)}
        />
        <small>Adds a task with this due date.</small>
      </div>
      <div className="browser-save-status" role="status">
        {unavailable && <p className="small muted">{unavailable}</p>}
        {state.step === "done" && (
          <>
            <p>{state.message}</p>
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
          </>
        )}
      </div>
      {state.step === "error" && (
        <p className="form-error" role="alert">
          {state.message}
        </p>
      )}
    </div>
  );
}
