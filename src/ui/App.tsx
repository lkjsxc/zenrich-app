import { Message } from "./shared";
import { useState, useEffect, useRef, useSyncExternalStore } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  BookOpenText,
  Home,
  Settings2,
  PanelsTopLeft,
  Search,
  X,
  ShieldCheck,
  Archive as ArchiveIcon,
  FolderDown,
  Ellipsis,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { db } from "../core/db";
import { localDate, taskToday } from "../core/domain";
import { defaultSettings } from "../core/schema";
import { modules } from "../modules/registry";
import { AppContext, type Route } from "./context";
import type { Spot } from "./SearchResults";
import { Today } from "../modules/Today";
import { Planner } from "../modules/Planner";
import { Library } from "../modules/Library";
import { Review } from "../modules/Review";
import { Assistant } from "../modules/Assistant";
import { Lectures } from "../modules/Lectures";
import { Settings } from "../modules/Settings";
import { Guide } from "../modules/Guide";
import { Toolkit } from "../modules/Toolkit";
import { Archive } from "../modules/Archive";
import { ArchiveBrowse } from "../modules/ArchiveBrowse";
import { StudySyncController } from "../modules/StudySyncStatus";
import { Study } from "../modules/Study";
import { prepareStudy } from "../study/session";
import { credentials } from "../ai/credentials";
import { STUDY_VERSION } from "../study/model";
import { UpdateNotice } from "./UpdateNotice";
import { UniversityLinks } from "./UniversityLinks";
import { MenuButton } from "./BrowserTabs";
import {
  openUniversity,
  useCoversBrowser,
  useUniversityBrowser,
} from "./browser-state";
import {
  isDesktop,
  isUniversityAddress,
  openExternal,
} from "../core/desktop-browser";
import { isNewView, pageLabel, paneById, type ViewId } from "../core/tiles";
import {
  focusedView,
  initTiles,
  tileState,
  navigate,
  showBrowser,
  useTiles,
  closeHidden,
} from "./tiles-state";
import { Workspace } from "./Tiles";
import { useStrayDrops } from "./stray-drops";
import { useVideoVolume } from "../core/video-volume";
import { corePlaces, isPlace } from "./places";
const watchDay = (changed: () => void) => {
  const timer = setInterval(changed, 15_000);
  return () => clearInterval(timer);
};
const currentDay = () => `${localDate()} ${taskToday({ id: "zenstudy:" })}`;
const toolRoutes = ["collect", "assistant", "lectures"];
const RAIL_KEY = "zenrich-sidebar";
/** A saved choice wins; otherwise narrower windows start with the icon rail. */
function initialRail() {
  try {
    const saved = localStorage.getItem(RAIL_KEY);
    if (saved) return saved === "rail";
  } catch {
    /* The sidebar width is a convenience only. */
  }
  return matchMedia("(max-width: 1199px)").matches;
}
const routes: Route[] = [
  "today",
  "browser",
  "planner",
  "library",
  "review",
  "assistant",
  "lectures",
  "study",
  "archive",
  "collect",
  "toolkit",
  "guide",
  "settings",
];
function applyTheme(theme: "light" | "dark" | "system") {
  const root = document.documentElement;
  if (theme === "system") delete root.dataset.theme;
  else root.dataset.theme = theme;
  try {
    localStorage.setItem("zenrich-theme", theme);
  } catch {
    /* A remembered theme is a convenience only. */
  }
}
export function App() {
  useStrayDrops();
  useEffect(() => {
    // Remove only the obsolete embedding downloads; retain OCR and user data.
    if ("caches" in window)
      void (async () => {
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          for (const request of await cache.keys())
            if (/\/embeddinggemma(?:-2)?(?:-ONNX)?\//i.test(request.url))
              await cache.delete(request);
        }
      })().catch(() => {});
    void credentials
      .restore()
      .then(() => prepareStudy())
      .catch(() =>
        setToast(
          "Saved connections could not be restored. Open Settings to retry.",
        ),
      );
  }, []);
  const [compact, setCompact] = useState(
    () => matchMedia("(max-width: 800px)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(max-width: 800px)");
    const changed = () => setCompact(media.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    const openLink = async (event: MouseEvent) => {
      const anchor = (event.target as Element)?.closest?.("a");
      if (
        !anchor ||
        anchor.target !== "_blank" ||
        !/^https?:$/.test(new URL(anchor.href).protocol)
      )
        return;
      event.preventDefault();
      try {
        if (isUniversityAddress(anchor.href)) {
          await openUniversity(anchor.href);
          go("browser");
        } else await openExternal(anchor.href);
      } catch {
        setToast("The link could not be opened. Copy it into your browser.");
      }
    };
    document.addEventListener("click", openLink);
    return () => document.removeEventListener("click", openLink);
  }, []);
  // The address names a place, or the Browser (the page in use).
  const [initial] = useState(() =>
    routes.find((r) => location.hash === "#/" + r),
  );
  initTiles(
    initial === "browser" ? undefined : initial,
    (view) =>
      isPlace(view) || isNewView(view) || (isDesktop() && !!pageLabel(view)),
  );
  useTiles();
  // Render again when the day changes, so an open window keeps no old "Today".
  useSyncExternalStore(watchDay, currentDay);
  const shownView = focusedView();
  // Where you are: the place in front of the focused tile, or the Browser.
  const route: Route = isPlace(shownView) ? shownView : "browser";
  const browser = useUniversityBrowser();
  const wantsBrowser = useRef(initial === "browser");
  useEffect(() => {
    if (!wantsBrowser.current || !browser.ready) return;
    wantsBrowser.current = false;
    showBrowser(browser.active);
  }, [browser.ready, browser.active]);
  useEffect(() => {
    if (location.hash !== "#/" + route)
      history.replaceState(null, "", "#/" + route);
  }, [route]);
  const [query, setQuery] = useState(""),
    [toolsOpen, setToolsOpen] = useState(false),
    [opened, setOpened] = useState<{ id: string | null; spot?: Spot }>({
      id: null,
    }),
    [menu, setMenu] = useState(false),
    [toast, setToast] = useState("");
  const noteId = opened.id;
  const openNote = (id: string | null, spot?: Spot) => setOpened({ id, spot });
  const desktop = isDesktop();
  const [rail, setRail] = useState(initialRail);
  const toggleRail = () =>
    setRail((was) => {
      try {
        localStorage.setItem(RAIL_KEY, was ? "full" : "rail");
      } catch {
        /* The sidebar width is a convenience only. */
      }
      return !was;
    });
  // The rail is a wide-window choice; the narrow drawer always has labels.
  const railed = rail && !compact;
  useCoversBrowser(compact && menu);
  const notes =
      useLiveQuery(() => db.notes.orderBy("updatedAt").reverse().toArray()) ??
      [],
    tasks = useLiveQuery(() => db.tasks.toArray()) ?? [],
    cards = useLiveQuery(() => db.cards.toArray()) ?? [],
    decks = useLiveQuery(() => db.decks.orderBy("name").toArray()) ?? [];
  const activeNotes = notes.filter((n) => n.archivedAt === undefined);
  const activeTasks = tasks.filter((t) => t.archivedAt === undefined);
  const activeCards = cards.filter((c) => c.archivedAt === undefined);
  const loadedSettings = useLiveQuery(
    async () =>
      (await db.settings.get("main")) ?? structuredClone(defaultSettings),
  );
  const settings = loadedSettings ?? defaultSettings;
  const shownTools = loadedSettings?.modules.join(" ");
  useEffect(() => {
    if (shownTools === undefined) return;
    const on = shownTools.split(" ");
    closeHidden((p) => corePlaces.includes(p as never) || on.includes(p));
  }, [shownTools]);
  // Focus can only return once the page behind the drawer is no longer inert.
  function closeMenu() {
    setMenu(false);
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>(".mobile-menu")?.focus(),
    );
  }
  /** Keys go to the tile now in front (its content, for reading on). */
  function focusShown() {
    requestAnimationFrame(() => {
      const { focus } = tileState();
      document
        .querySelector<HTMLElement>(`[data-tile="${focus}"] .tile-body`)
        ?.focus();
    });
  }
  function openInLibrary(id: string | null) {
    // The selection is explicit: only this path may arrive with a page open.
    setQuery("");
    openNote(id);
    navigate("library");
    setMenu(false);
    focusShown();
  }
  function go(r: Route, moveFocus = true) {
    if (r === "library") openNote(null);
    if (r === "browser") showBrowser(browserNow.current.active);
    else navigate(r);
    setMenu(false);
    if (moveFocus) focusShown();
  }
  const browserNow = useRef(browser);
  browserNow.current = browser;
  useEffect(() => {
    const change = () => {
      const r = routes.find((r) => location.hash === "#/" + r);
      if (r) go(r, false);
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
    // `go` reads the latest state through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => applyTheme(settings.theme), [settings.theme]);
  useVideoVolume(settings.videoVolume);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 7000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (!menu || !compact) return;
    const nav = document.getElementById("workspace-navigation");
    nav?.querySelector<HTMLButtonElement>(".sidebar-close")?.focus();
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        const controls = [
          ...(nav?.querySelectorAll<HTMLElement>(
            "a[href], button:not(:disabled), summary",
          ) ?? []),
        ].filter((el) => el.getClientRects().length > 0);
        const first = controls[0],
          last = controls.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
      if (e.key === "Escape") {
        closeMenu();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [menu, compact]);
  async function run(fn: () => Promise<unknown>, success?: string) {
    try {
      await fn();
      if (success) setToast(success);
      return true;
    } catch (e) {
      setToast(
        e instanceof Error
          ? e.message
          : "Something went wrong. Your data has not been cleared.",
      );
      return false;
    }
  }
  const everyday = ["study", "library", "planner", "review"];
  const dueCards = activeCards.filter((c) => c.due <= Date.now()).length;
  const nav = [
    { id: "today", nav: "Today", icon: Home },
    ...everyday.flatMap((id) =>
      modules.filter((m) => m.id === id && settings.modules.includes(id)),
    ),
    { id: "archive", nav: "Archive", icon: ArchiveIcon },
  ];
  const tools = modules.filter(
    (m) => !everyday.includes(m.id) && settings.modules.includes(m.id),
  );
  const enabled = (place: ViewId) =>
    corePlaces.includes(place as never) || settings.modules.includes(place);
  const renderPlace = (place: ViewId) =>
    !enabled(place) ? (
      <Toolkit />
    ) : place === "today" ? (
      <Today />
    ) : place === "planner" ? (
      <Planner />
    ) : place === "library" ? (
      <Library />
    ) : place === "review" ? (
      <Review />
    ) : place === "assistant" ? (
      <Assistant />
    ) : place === "archive" ? (
      <ArchiveBrowse />
    ) : place === "collect" ? (
      <Archive />
    ) : place === "lectures" ? (
      <Lectures />
    ) : place === "study" ? (
      <Study />
    ) : place === "guide" ? (
      <Guide />
    ) : place === "toolkit" ? (
      <Toolkit />
    ) : (
      <Settings />
    );
  // Mount forms only after hydration, so their initial state uses saved settings.
  if (!loadedSettings)
    return (
      <main className="workspace-loading" aria-busy="true">
        <img src="./icon.svg" width="44" height="44" alt="" />
        <h1>Zenrich</h1>
        <p className="muted">
          <span className="browser-spinner" aria-hidden="true" />
          Loading your workspace…
        </p>
      </main>
    );
  return (
    <AppContext.Provider
      value={{
        notes: activeNotes,
        tasks: activeTasks,
        cards: activeCards,
        decks,
        settings,
        route,
        query,
        setQuery,
        noteId,
        spot: opened.spot,
        openNote,
        openInLibrary,
        go,
        notify: setToast,
        run,
      }}
    >
      <StudySyncController />
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        Skip to content
      </a>
      <div className={"app-shell" + (railed ? " rail" : "")}>
        <aside
          id="workspace-navigation"
          className={"sidebar " + (menu ? "open" : "")}
          inert={compact && !menu}
        >
          <div className="sidebar-head">
            <a className="brand" href="#/today" onClick={() => go("today")}>
              <img src="./icon.svg" width="28" height="28" alt="" />
              <span className="nav-label">
                zenrich<span className="brand-dot">.</span>
              </span>
            </a>
            <button
              className="icon-button sidebar-rail"
              aria-label={rail ? "Expand sidebar" : "Collapse sidebar"}
              title={rail ? "Expand sidebar" : "Collapse sidebar"}
              aria-pressed={rail}
              onClick={toggleRail}
            >
              {rail ? (
                <PanelLeftOpen size={18} />
              ) : (
                <PanelLeftClose size={18} />
              )}
            </button>
            <button
              className="icon-button sidebar-close"
              aria-label="Close navigation"
              onClick={closeMenu}
            >
              <X size={19} />
            </button>
          </div>
          {settings.modules.includes("library") &&
            (railed ? (
              <button
                className="nav-item sidebar-search-rail"
                title="Search your library"
                onClick={() => {
                  go("library", false);
                  requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLInputElement>(".library-search input")
                      ?.focus(),
                  );
                }}
              >
                <Search size={19} aria-hidden="true" />
                <span className="nav-label">Search</span>
              </button>
            ) : (
              <label className="global-search">
                <Search size={16} />
                <input
                  aria-label="Search library"
                  placeholder="Search your library"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    if (route !== "library") go("library", false);
                    else openNote(null);
                  }}
                />
              </label>
            ))}
          <UniversityLinks rail={railed} />
          <nav className="nav-group" aria-label="Workspace">
            <p className="nav-heading" aria-hidden="true">
              Workspace
            </p>
            {nav.map((n) => (
              <button
                className={route === n.id ? "nav-item active" : "nav-item"}
                key={n.id}
                onClick={() => go(n.id as Route)}
                aria-current={route === n.id ? "page" : undefined}
                title={railed ? n.nav : undefined}
              >
                <n.icon size={19} aria-hidden="true" />
                <span className="nav-label">{n.nav}</span>
                {n.id === "review" && dueCards > 0 && (
                  <span
                    className="nav-count"
                    aria-label={`${dueCards} cards due`}
                  >
                    {dueCards}
                  </span>
                )}
              </button>
            ))}
          </nav>
          <details
            className="nav-tools"
            open={toolsOpen || toolRoutes.includes(route)}
            onToggle={(e) => setToolsOpen(e.currentTarget.open)}
          >
            <summary title={railed ? "More tools" : undefined}>
              <Ellipsis size={19} aria-hidden="true" />
              <span className="nav-label">More tools</span>
            </summary>
            <nav aria-label="Learning tools">
              <button
                className={"nav-item " + (route === "collect" ? "active" : "")}
                onClick={() => go("collect")}
                aria-current={route === "collect" ? "page" : undefined}
                title={railed ? "Collect courses" : undefined}
              >
                <FolderDown size={19} aria-hidden="true" />
                <span className="nav-label">Collect courses</span>
              </button>
              {tools.map((n) => (
                <button
                  key={n.id}
                  className={"nav-item " + (route === n.id ? "active" : "")}
                  onClick={() => go(n.id as Route)}
                  aria-current={route === n.id ? "page" : undefined}
                  title={railed ? n.nav : undefined}
                >
                  <n.icon size={19} aria-hidden="true" />
                  <span className="nav-label">{n.nav}</span>
                </button>
              ))}
            </nav>
          </details>
          <div className="sidebar-bottom">
            <button
              className={"nav-item " + (route === "toolkit" ? "active" : "")}
              onClick={() => go("toolkit")}
              title={railed ? "Customize tools" : undefined}
            >
              <PanelsTopLeft size={19} aria-hidden="true" />
              <span className="nav-label">Customize tools</span>
            </button>
            <button
              className={"nav-item " + (route === "guide" ? "active" : "")}
              onClick={() => go("guide")}
              title={railed ? "Guide" : undefined}
            >
              <BookOpenText size={19} aria-hidden="true" />
              <span className="nav-label">Guide</span>
            </button>
            <button
              className={"nav-item " + (route === "settings" ? "active" : "")}
              onClick={() => go("settings")}
              title={railed ? "Settings" : undefined}
            >
              <Settings2 size={19} aria-hidden="true" />
              <span className="nav-label">Settings</span>
            </button>
            <div
              className="local-status"
              title={
                railed ? "Stored on this device. No account needed." : undefined
              }
            >
              <ShieldCheck size={16} aria-hidden="true" />
              <div className="nav-label">
                Stored on this device<small>No account needed</small>
              </div>
            </div>
          </div>
        </aside>
        {menu && (
          <button
            className="menu-scrim"
            tabIndex={-1}
            onClick={() => setMenu(false)}
            aria-label="Close navigation"
          />
        )}
        <div className="main-shell" inert={compact && menu}>
          <UpdateNotice />
          <main id="main" tabIndex={-1} aria-label="Workspace">
            <Workspace
              compact={compact}
              menu={
                compact ? (
                  <MenuButton open={menu} onToggle={() => setMenu(!menu)} />
                ) : undefined
              }
              renderPlace={renderPlace}
              footer={
                <footer className="app-footer">
                  <span>Stored on this device</span>
                  <span>Independent of ZEN University · v{STUDY_VERSION}</span>
                </footer>
              }
              onError={setToast}
            />
          </main>
        </div>
      </div>
      {toast && (
        <div className="toast" role="status">
          <Message as="span" tone="plain" text={toast} />
          <button aria-label="Dismiss message" onClick={() => setToast("")}>
            <X size={16} />
          </button>
        </div>
      )}
    </AppContext.Provider>
  );
}
