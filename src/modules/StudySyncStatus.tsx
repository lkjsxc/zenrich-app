import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  hasStudyConnection,
  refreshCourses,
  refreshDeadlines,
  studyCache,
} from "../study/catalog";
import { browserViews, isDesktop } from "../core/desktop-browser";
import { desktopTask, desktopTaskBusy } from "../archive/desktop-client";

let deadlineRequest: Promise<void> | undefined;
let courseRequest: Promise<unknown> | undefined;
async function withCrossTabLock<T>(
  name: string,
  work: () => Promise<T>,
): Promise<T | undefined> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(name, { ifAvailable: true }, (lock) =>
      lock ? work() : undefined,
    );
  }
  return work();
}
/**
 * The desktop app reads Study through its private collector, which uses the
 * same signed-in profile as the Zenrich tabs. It holds one task at a time.
 */
const desktopSync = (kind: "deadlines" | "courses") => async () => {
  if (desktopTaskBusy())
    throw new Error(
      "Zenrich is collecting or transcribing. Study will be read when it finishes.",
    );
  await desktopTask({ kind });
};
const canSync = () => hasStudyConnection() || isDesktop();
export function syncDeadlines() {
  if (!deadlineRequest)
    deadlineRequest = withCrossTabLock(
      "zenrich-study-deadlines",
      isDesktop() ? desktopSync("deadlines") : refreshDeadlines,
    )
      .then(() => {})
      .finally(() => {
        deadlineRequest = undefined;
      });
  return deadlineRequest;
}
export function syncCourses() {
  if (!courseRequest)
    courseRequest = withCrossTabLock(
      "zenrich-study-courses",
      isDesktop()
        ? desktopSync("courses")
        : () => refreshCourses().then(() => {}),
    ).finally(() => {
      courseRequest = undefined;
    });
  return courseRequest;
}
/**
 * Desktop: read Study only once the student has signed in, as far as Zenrich
 * can tell: an earlier read succeeded, or a Study tab is open past sign-in.
 */
async function desktopSignedIn() {
  const [deadlines, courses] = await Promise.all([
    studyCache.status.get("deadlines"),
    studyCache.status.get("courses"),
  ]);
  if (deadlines?.updatedAt || courses?.updatedAt) return true;
  const views = await browserViews().catch(() => undefined);
  return !!views?.tabs.some((tab) => {
    try {
      const host = new URL(tab.address).hostname;
      return (
        (host === "nnn.ed.nico" || host.endsWith(".nnn.ed.nico")) &&
        !tab.loading &&
        tab.title !== "Sign in"
      );
    } catch {
      return false;
    }
  });
}

// The extension and the desktop app read Study with the student's own
// signed-in profile. Opening the application does not start Study
// automation or collection; it only refreshes the catalogue and deadlines.
export function StudySyncController() {
  useEffect(() => {
    if (!canSync()) return;
    const check = async () => {
      if (isDesktop() && !(await desktopSignedIn())) return;
      const now = Date.now();
      const deadlines = await studyCache.status.get("deadlines");
      if (
        deadlines?.error
          ? now >= (deadlines.retryAt ?? 0) &&
            now - (deadlines.attemptedAt ?? 0) >= 60 * 60 * 1000
          : !deadlines?.updatedAt ||
            now - deadlines.updatedAt >= 6 * 60 * 60 * 1000
      )
        void syncDeadlines().catch(() => {});
      const courses = await studyCache.status.get("courses");
      if (
        courses?.error
          ? now >= (courses.retryAt ?? 0) &&
            now - (courses.attemptedAt ?? 0) >= 60 * 60 * 1000
          : !courses?.updatedAt ||
            now - courses.updatedAt >= 24 * 60 * 60 * 1000
      )
        void syncCourses().catch(() => {});
    };
    void check();
    // Desktop checks more often so the first read follows a new sign-in.
    const timer = window.setInterval(
      () => void check().catch(() => {}),
      (isDesktop() ? 5 : 60) * 60 * 1000,
    );
    return () => window.clearInterval(timer);
  }, []);
  return null;
}
export function StudySyncStatus() {
  const status = useLiveQuery(() => studyCache.status.get("deadlines"));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  if (!canSync())
    return (
      <p className="muted small">
        Study deadlines sync in the Zenrich desktop app or the browser
        extension, where you are signed in to ZEN Study. Tasks saved on this
        device remain available.
      </p>
    );
  return (
    <div className="section-toolbar">
      <span role="status" className="muted small">
        {status?.error
          ? `Study sync unavailable: ${status.error} `
          : "Study deadlines "}
        {status?.updatedAt
          ? `Last updated ${new Date(status.updatedAt).toLocaleString()}.`
          : "Not yet updated."}
      </span>
      <button
        className="button quiet"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setNotice("");
          void syncDeadlines()
            .catch((e) => {
              // Read errors are saved in the sync status; show only the rest.
              if (e instanceof Error && e.message.startsWith("Zenrich is"))
                setNotice(e.message);
            })
            .finally(() => setBusy(false));
        }}
      >
        {busy ? "Updating…" : "Refresh Study deadlines"}
      </button>
      {notice && (
        <span className="muted small" role="status">
          {notice}
        </span>
      )}
    </div>
  );
}
