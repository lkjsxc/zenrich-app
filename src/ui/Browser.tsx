import { Message } from "./shared";
import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  BookOpen,
  BookmarkPlus,
  CalendarDays,
  CircleAlert,
  CircleCheck,
  EyeOff,
  GraduationCap,
  History,
  Info,
  Landmark,
  Lock,
  MonitorPlay,
  Pause,
  Play,
  RotateCw,
  TriangleAlert,
  X,
} from "lucide-react";
import { db } from "../core/db";
import { dayLabel, pendingTasks, taskToday } from "../core/domain";
import {
  browserAction,
  isDesktop,
  type BrowserActionName,
  type UniversityBrowserView,
} from "../core/desktop-browser";
import {
  parseSession,
  PORTAL_HOME,
  SESSION_KEY,
  siteOf,
  STUDY_HOME,
  tabTitle,
} from "../core/browser-tabs";
import {
  describeBrowserError,
  describeBrowserStatus,
  type NoticeTone,
} from "../core/browser-notice";
import { chapterTitle, runTitle } from "../study/presentation";
import { DownloadImport } from "./DownloadImport";
import { SavePanel } from "./SavePanel";
import { autoStudy, StudyPanel } from "./StudyPanel";
import { TranscriptPanel } from "./TranscriptPanel";
import { TabVolume } from "./TabVolume";
import { haltDesktopRun, useDesktopStudy } from "../study/desktop";
import { TabIcon } from "./BrowserTabs";
import {
  openUniversity,
  refreshBrowser,
  useBrowserCovered,
  usePagePlacement,
  useStudyPanelRequest,
  useUniversityBrowser,
} from "./browser-state";
import { open as openTile } from "./tiles-state";
import type { ViewId } from "../core/tiles";
import { corePlaces, placeIcon, placeNames, places } from "./places";
import { useApp } from "./context";

const toneIcon: Record<NoticeTone, typeof Info> = {
  info: Info,
  ok: CircleCheck,
  warn: TriangleAlert,
  danger: CircleAlert,
};

/** Native status after a page saved a file (see browser.rs on_download). */
const DOWNLOAD_SAVED = "Download saved to Downloads/Zenrich";

/** The helpers beside the page, one at a time (the page narrows). */
type Side = "study" | "save" | "transcript";
const sides: { id: Side; name: string }[] = [
  { id: "study", name: "Study" },
  { id: "save", name: "Save" },
  { id: "transcript", name: "Transcript" },
];

/** "www.nnn.ed.nico/courses/9" → the host, then the rest in quieter text. */
function splitAddress(address: string) {
  const bare = address.replace(/^https:\/\//, "");
  const cut = bare.indexOf("/");
  return cut < 0
    ? { host: bare, path: "" }
    : { host: bare.slice(0, cut), path: bare.slice(cut) };
}

/**
 * One university page in a tile: its toolbar, the page and its helpers.
 * The tabs are the tile's (Tiles.tsx). Zenrich draws the chrome; the page
 * itself is a native view the desktop app places over the viewport element
 * below. Desktop only: only the desktop app can embed these pages.
 */
export function PageTile({
  view: shown,
  tile,
}: {
  view: UniversityBrowserView;
  /** The tile it is drawn in (element ids stay unique across tiles). */
  tile: string;
}) {
  const { unavailable } = useUniversityBrowser();
  const study = useDesktopStudy();
  const covered = useBrowserCovered();
  const [error, setError] = useState("");
  // An action's error is about the page it ran on: drop it when the tab
  // shows another page, or it stays over every later page (seen on 0.6.17).
  useEffect(() => setError(""), [shown.label, shown.address]);
  const [side, setSide] = useState<Side | null>(null);
  useStudyPanelRequest(shown.label, () => setSide("study"));
  const toggles = {
    study: useRef<HTMLButtonElement>(null),
    save: useRef<HTMLButtonElement>(null),
    transcript: useRef<HTMLButtonElement>(null),
  };
  const viewport = useRef<HTMLDivElement>(null);
  usePagePlacement(shown.label, viewport);

  const run = (label: string, action: BrowserActionName) => {
    setError("");
    return browserAction(label, action)
      .catch((e) => setError(describeBrowserError(String(e))))
      .finally(refreshBrowser);
  };

  const notice = describeBrowserStatus(shown.status);
  const Notice = notice && toneIcon[notice.tone];
  const signIn = siteOf(shown.address) === "sign-in";
  const message =
    error ||
    (unavailable ? describeBrowserError("Browser state unavailable.") : "");
  const address = splitAddress(shown.address);
  const closeSide = () => {
    const from = side;
    setSide(null);
    if (from) toggles[from].current?.focus();
  };
  const toggle = (id: Side) => setSide((open) => (open === id ? null : id));
  const sideButton = (id: Side) => ({
    ref: toggles[id],
    "aria-expanded": side === id,
    "aria-controls": side === id ? `browser-${id}-${tile}` : undefined,
    onClick: () => toggle(id),
  });
  return (
    <section
      className="browser"
      aria-label={tabTitle(shown)}
      aria-busy={shown.loading || undefined}
    >
      <h1 className="sr-only">{tabTitle(shown)}</h1>
      <div
        className="browser-toolbar"
        data-loading={shown.loading || undefined}
      >
        <div className="browser-nav">
          {(
            [
              ["back", "Back", ArrowLeft],
              ["forward", "Forward", ArrowRight],
              ["reload", "Reload", RotateCw],
            ] as const
          ).map(([action, label, Icon]) => (
            <button
              type="button"
              className="icon-button"
              key={action}
              aria-label={label}
              title={label}
              onClick={() => void run(shown.label, action)}
            >
              <Icon size={18} />
            </button>
          ))}
        </div>
        <div className="browser-address" role="group" aria-label="Page address">
          <Lock size={14} aria-hidden="true" />
          <span title={shown.address}>
            {address.host ? (
              <>
                <span className="address-host">{address.host}</span>
                <span className="address-path">{address.path}</span>
              </>
            ) : (
              "Opening…"
            )}
          </span>
          {(shown.loading || signIn) && (
            <span className="badge">
              {shown.loading ? "Loading…" : "Sign-in page"}
            </span>
          )}
        </div>
        <TabVolume key={shown.label} view={shown} onError={setError} />
        <div className="browser-tools">
          <button
            type="button"
            className="icon-button"
            aria-label="Save to Library"
            title="Save to Library"
            {...sideButton("save")}
          >
            <BookmarkPlus size={18} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Transcript"
            title="Transcript"
            {...sideButton("transcript")}
          >
            <AudioLines size={18} />
          </button>
          {siteOf(shown.address) === "study" && (
            <AutoStudyButton
              view={shown}
              onOpen={() => setSide("study")}
              onError={(e) => setError(e)}
            />
          )}
          <button
            type="button"
            className="icon-button"
            aria-label="Study helper"
            title="Study helper: progress, options and quiz answers"
            {...sideButton("study")}
          >
            <MonitorPlay size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Open in system browser"
            title="Open in system browser"
            onClick={() => void run(shown.label, "external")}
          >
            <ArrowUpRight size={18} />
          </button>
        </div>
        <div className="browser-progress" aria-hidden="true" />
      </div>
      <div className="browser-sheet">
        {notice && Notice && (
          <div className={"browser-notice " + notice.tone} role="status">
            <Notice size={18} aria-hidden="true" />
            <p>
              <strong>{notice.title}</strong>
              {notice.detail && <span> {notice.detail}</span>}
            </p>
            {shown.download && shown.status === DOWNLOAD_SAVED && (
              <DownloadImport
                download={shown.download}
                address={shown.address}
              />
            )}
          </div>
        )}
        {message && (
          <p className="browser-error" role="alert">
            <CircleAlert size={18} aria-hidden="true" />
            <Message as="span" text={message} />
          </p>
        )}
        <div className="browser-body">
          <div className="browser-viewport" ref={viewport}>
            <PagePlaceholder view={shown} covered={covered} />
          </div>
          {side && (
            <HelperPanel
              side={side}
              tile={tile}
              onSide={setSide}
              onClose={closeSide}
            >
              {side === "study" ? (
                <StudyPanel key={shown.label} view={shown} />
              ) : side === "save" ? (
                <SavePanel key={shown.label} view={shown} />
              ) : (
                <TranscriptPanel />
              )}
            </HelperPanel>
          )}
        </div>
      </div>
    </section>
  );
}

/** The tab's Study course from its address, e.g. "/courses/12". */
const courseOf = (address: string) =>
  address.match(
    /^https:\/\/(?:www\.)?nnn\.ed\.nico(\/courses\/\d+)(?:[/?#]|$)/,
  )?.[1];

/**
 * Auto-study in the page toolbar, where the student already is: start,
 * resume or pause the run that plays this course's videos and answers its
 * quizzes, in one click. The Study helper opens beside the page to show it.
 */
function AutoStudyButton({
  view,
  onOpen,
  onError,
}: {
  view: UniversityBrowserView;
  onOpen: () => void;
  onError: (message: string) => void;
}) {
  const study = useDesktopStudy();
  const [busy, setBusy] = useState(false);
  const course = courseOf(view.address);
  const saved = useLiveQuery(
    () =>
      db.studyRuns
        .where("plan.course")
        .equals(course ?? "")
        .toArray(),
    [course],
  );
  const here = study.active && study.label === view.label;
  const elsewhere = study.active && !here;
  const resumable = (saved ?? []).some(
    (r) => !["done", "stopped"].includes(r.status),
  );
  const act = (work: () => Promise<unknown>) => {
    onOpen();
    setBusy(true);
    onError("");
    void work()
      .catch((e) =>
        onError(
          e instanceof Error
            ? e.message
            : String(e || "Study could not start."),
        ),
      )
      .finally(() => setBusy(false));
  };
  if (here)
    return (
      <button
        type="button"
        className="button auto-study running"
        disabled={busy}
        aria-label="Pause auto-study"
        title="Pause auto-study; your place is kept"
        onClick={() => act(() => haltDesktopRun(false))}
      >
        <Pause size={16} aria-hidden="true" />
        <span className="auto-study-label">Pause</span>
        <span className="auto-study-count">
          {study.record?.checkpoint.completed ?? 0} done
        </span>
      </button>
    );
  const label = elsewhere
    ? "Running elsewhere"
    : resumable
      ? "Resume auto-study"
      : "Auto-study";
  return (
    <button
      type="button"
      className="button primary auto-study"
      aria-label={label}
      disabled={busy || view.loading || elsewhere}
      title={
        elsewhere
          ? "Auto-study is running in another tab"
          : "Plays this course's videos in order and answers its short quizzes, from the first unfinished material"
      }
      onClick={() => act(() => autoStudy(view.label))}
    >
      <Play size={16} aria-hidden="true" />
      <span className="auto-study-label">{label}</span>
    </button>
  );
}

/**
 * Beside the page, never over it: the native page cannot be overlapped, so
 * the page narrows while a helper is open. One helper at a time.
 */
function HelperPanel({
  side,
  tile,
  onSide,
  onClose,
  children,
}: {
  side: Side;
  tile: string;
  onSide: (side: Side) => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const study = useDesktopStudy();
  const on: Record<Side, boolean> = {
    study: study.active,
    save: false,
    transcript: study.transcripts,
  };
  return (
    <aside
      className="browser-side"
      id={`browser-${side}-${tile}`}
      data-side={side}
      aria-labelledby={`browser-side-${side}-${tile}`}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="browser-side-head">
        <div className="segmented" role="tablist" aria-label="Helpers">
          {sides.map((s) => (
            <button
              type="button"
              role="tab"
              key={s.id}
              id={`browser-side-${s.id}-${tile}`}
              aria-selected={side === s.id}
              className={side === s.id ? "selected" : undefined}
              onClick={() => onSide(s.id)}
            >
              {s.name}
              {on[s.id] && (
                <span
                  className="open-dot"
                  role="img"
                  aria-label={s.id === "study" ? "running" : "on"}
                />
              )}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Close helpers"
          title="Close (Esc)"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </header>
      <div className="browser-side-body" role="tabpanel">
        {children}
      </div>
    </aside>
  );
}

/**
 * What the viewport shows under the native page: visible while the page
 * loads, and while a dialog or menu has hidden it.
 */
function PagePlaceholder({
  view,
  covered,
}: {
  view: UniversityBrowserView;
  covered: boolean;
}) {
  return (
    <div className="browser-placeholder">
      <span className="placeholder-icon" aria-hidden="true">
        {covered ? <EyeOff size={22} /> : <TabIcon view={view} />}
      </span>
      <strong>{tabTitle(view)}</strong>
      <span className="small muted">
        {covered
          ? "The page is hidden while a menu, a dialog or a moved tab is in front of it."
          : view.loading
            ? "Loading the page…"
            : "Opening the page…"}
      </span>
    </div>
  );
}

/**
 * A tile's New tab page: university sites, Zenrich places and where you
 * left off. What is chosen takes this tab's place.
 */
export function NewTabPage({ view }: { view: ViewId }) {
  const { tabs: all } = useUniversityBrowser();
  const { settings, notify } = useApp();
  const tabs = all.filter((t) => t.kind === "tab");
  const desktop = isDesktop();
  const open = async (url: string) => {
    // Only the desktop app can show university pages in a tab.
    if (!desktop) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    try {
      await openUniversity(url, { replace: view });
    } catch (e) {
      notify(describeBrowserError(String(e)));
    }
  };
  const tools = places.filter(
    (p) =>
      p !== "toolkit" &&
      p !== "settings" &&
      (corePlaces.includes(p) || settings.modules.includes(p)),
  );
  const runs = useLiveQuery(() =>
    db.studyRuns.orderBy("updatedAt").reverse().limit(20).toArray(),
  );
  const tasks = useLiveQuery(() => db.tasks.toArray());
  const due = pendingTasks(
    (tasks ?? []).filter((t) => t.archivedAt === undefined),
  ).slice(0, 4);
  const chapters = (runs ?? [])
    .filter(
      (r, i, all) =>
        all.findIndex((o) => o.checkpoint.chapter === r.checkpoint.chapter) ===
        i,
    )
    .slice(0, 3);
  const [session] = useState(() => {
    try {
      return parseSession(localStorage.getItem(SESSION_KEY));
    } catch {
      return [];
    }
  });
  const [reopening, setReopening] = useState(false);
  const reopen = async () => {
    setReopening(true);
    try {
      for (const address of session) await open(address);
    } finally {
      setReopening(false);
    }
  };
  const isOpen = (site: "study" | "portal") =>
    tabs.some((t) => siteOf(t.address) === site);
  return (
    <div className="newtab">
      <header className="newtab-head">
        <h2 className="newtab-heading">Where to?</h2>
        <p className="muted">
          {desktop
            ? "A university site or a Zenrich tool opens in this tab."
            : "A Zenrich tool opens in this tab; university sites open in your browser."}
        </p>
      </header>
      <div className="newtab-sites">
        {(
          [
            [
              "study",
              STUDY_HOME,
              "ZEN Study",
              "Lectures, quizzes and reports",
              GraduationCap,
            ],
            [
              "portal",
              PORTAL_HOME,
              "ZEN Portal",
              "Registration, grades and notices",
              Landmark,
            ],
          ] as const
        ).map(([site, href, name, what, Icon]) => (
          <button
            type="button"
            className="newtab-site"
            key={site}
            onClick={() => void open(href)}
          >
            <span className="newtab-site-icon" aria-hidden="true">
              <Icon size={22} />
            </span>
            <span>
              <strong>{name}</strong>
              <span className="small muted">{what}</span>
            </span>
            {isOpen(site) && (
              <span className="badge newtab-open">
                <span className="open-dot" aria-hidden="true" />
                Open
              </span>
            )}
          </button>
        ))}
      </div>
      <nav className="newtab-places" aria-label="Zenrich">
        {tools.map((p) => {
          const Icon = placeIcon(p);
          return (
            <button
              type="button"
              key={p}
              className="newtab-place"
              onClick={() => openTile(p, { replace: view })}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{placeNames[p]}</span>
            </button>
          );
        })}
      </nav>
      {session.length > 0 && tabs.length === 0 && (
        <section className="newtab-session" aria-labelledby="newtab-session">
          <History size={18} aria-hidden="true" />
          <p>
            <strong id="newtab-session">Last session</strong>
            <span className="small muted">
              {session.length === 1
                ? "1 page was open when you last used the browser."
                : `${session.length} pages were open when you last used the browser.`}
            </span>
          </p>
          <button
            type="button"
            className="button secondary"
            disabled={reopening}
            onClick={() => void reopen()}
          >
            {reopening ? "Reopening…" : "Reopen"}
          </button>
        </section>
      )}
      {(chapters.length > 0 || due.length > 0) && (
        <div className="newtab-columns">
          {chapters.length > 0 && (
            <section
              className="newtab-section"
              aria-labelledby="newtab-continue"
            >
              <h3 id="newtab-continue">Continue studying</h3>
              <ul className="newtab-list">
                {chapters.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() =>
                        void open(
                          "https://www.nnn.ed.nico" + r.checkpoint.chapter,
                        )
                      }
                    >
                      <BookOpen size={16} aria-hidden="true" />
                      <span>
                        <strong>{chapterTitle(r)}</strong>
                        <span className="small muted">{runTitle(r)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {due.length > 0 && (
            <section className="newtab-section" aria-labelledby="newtab-due">
              <h3 id="newtab-due">Due soon</h3>
              <ul className="newtab-list newtab-due">
                {due.map((t) => (
                  <li key={t.id}>
                    <span className="newtab-due-row">
                      <CalendarDays size={16} aria-hidden="true" />
                      <span>
                        <strong>{t.title}</strong>
                        <span className="small muted">
                          {t.course || "Personal"}
                        </span>
                      </span>
                      {t.due && (
                        <span
                          className={
                            "due" +
                            (t.due < taskToday(t)
                              ? " overdue"
                              : t.due === taskToday(t)
                                ? " today"
                                : "")
                          }
                        >
                          {dayLabel(t.due, taskToday(t))}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
      {/* The desktop app's own sign-in; the web app has none. */}
      {desktop && (
        <p className="small muted newtab-note">
          <Lock size={14} aria-hidden="true" />
          <span>
            One sign-in that stays on this computer. You sign in on the
            university&rsquo;s own pages; Zenrich never sees your password and
            shows only a shortened address.
          </span>
        </p>
      )}
    </div>
  );
}
