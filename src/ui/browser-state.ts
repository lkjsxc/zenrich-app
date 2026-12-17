import {
  useEffect,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  browserAction,
  browserLayout,
  browserOpen,
  browserViews,
  isDesktop,
  type BrowserPlace,
  type UniversityTabs,
} from "../core/desktop-browser";
import { planOpen, SESSION_KEY, sessionAddresses } from "../core/browser-tabs";
import { pageView, type ViewId, type Zone } from "../core/tiles";
import { closeView, open, placing, select } from "./tiles-state";

export interface BrowserState extends UniversityTabs {
  unavailable: boolean;
  /** The desktop app has answered at least once (its tab list is known). */
  ready: boolean;
}
const empty: BrowserState = {
  tabs: [],
  active: null,
  unavailable: false,
  ready: false,
};
let state = empty;
const listeners = new Set<(s: BrowserState) => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let polling = false;

function remember(tabs: UniversityTabs["tabs"]) {
  // Only sanitized Study/Portal addresses; sign-in pages are never kept.
  // An empty list is not saved, so closing the last tab keeps "Reopen".
  const addresses = sessionAddresses(tabs);
  if (!addresses.length) return;
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(addresses));
  } catch {
    /* Reopening tabs is a convenience only. */
  }
}

function publish(next: BrowserState) {
  state = next;
  listeners.forEach((l) => l(state));
}

async function poll() {
  polling = true;
  try {
    const tabs = await browserViews();
    remember(tabs.tabs);
    publish({ ...tabs, unavailable: false, ready: true });
  } catch {
    publish({ ...state, unavailable: true });
  }
  polling = false;
  timer = listeners.size ? setTimeout(poll, 500) : undefined;
}

/** Poll now instead of waiting for the next tick (after a command). */
export function refreshBrowser() {
  if (!isDesktop() || polling) return;
  if (timer) clearTimeout(timer);
  void poll();
}

/** One shared poll serves the sidebar, header links, browser and Collect courses. */
export function useUniversityBrowser(): BrowserState {
  const [value, setValue] = useState(state);
  useEffect(() => {
    if (!isDesktop()) return;
    listeners.add(setValue);
    if (!timer && !polling) void poll();
    else setValue(state);
    return () => {
      listeners.delete(setValue);
      if (!listeners.size && timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
  }, []);
  return value;
}

/** Where an opened page goes: a tile (default: the tile that shows pages), beside it, or in place of a New tab page. */
export interface OpenWhere {
  tile?: string;
  zone?: Zone;
  replace?: ViewId;
}

/**
 * Open a university address in the embedded browser, following planOpen:
 * a site's home shows its open tab; other links open a new tab, placed in a
 * tile. Returns the tab now shown.
 */
export async function openUniversity(url: string, where: OpenWhere = {}) {
  const plan = planOpen(url, state.tabs);
  let label: string;
  if (plan.kind === "show") {
    label = plan.label;
    await browserAction(label, "activate");
    select(pageView(label));
    // The New tab page it was chosen from has done its work.
    if (where.replace) closeView(where.replace);
  } else
    label = await placing(async () => {
      const opened = await browserOpen(url);
      open(pageView(opened), where);
      return opened;
    });
  refreshBrowser();
  return label;
}

// "Continue in Browser" (Today, Study): the chapter opens with the Study
// panel beside it, so a saved run is one click from where the student starts.
let studyRequested: string | null = null;
const studyListeners = new Set<() => void>();

/** Open a saved chapter and ask its page tile to show Study beside it. */
export async function openStudyChapter(url: string) {
  const label = await openUniversity(url);
  studyRequested = label;
  studyListeners.forEach((l) => l());
  return label;
}

/** Calls `open` when openStudyChapter asks for this page's Study panel. */
export function useStudyPanelRequest(label: string, open: () => void) {
  useEffect(() => {
    const take = () => {
      if (studyRequested !== label) return;
      studyRequested = null;
      open();
    };
    take();
    studyListeners.add(take);
    return () => {
      studyListeners.delete(take);
    };
    // `open` only sets state; the first one is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [label]);
}

// Native pages always paint above the workspace. Anything the workspace
// floats over the browser area (dialogs, the narrow-screen drawer) hides the
// page while it is open, instead of being covered by it.
let covers = 0;
const coverListeners = new Set<() => void>();
const coverChanged = () => coverListeners.forEach((l) => l());

export function useCoversBrowser(open: boolean) {
  useEffect(() => {
    if (!open) return;
    covers++;
    coverChanged();
    return () => {
      covers--;
      coverChanged();
    };
  }, [open]);
}

export function useBrowserCovered() {
  return useSyncExternalStore(
    (l) => {
      coverListeners.add(l);
      return () => coverListeners.delete(l);
    },
    () => covers > 0,
  );
}

// Each page tile reports its viewport; one scheduler measures them all and
// tells the desktop app where every shown page goes, in a single call, only
// when something changed. Nothing is sent until a page has been shown, so a
// fresh workspace never hides tabs the desktop app placed itself.
const viewports = new Map<string, HTMLElement>();
let sent = "[]";
let frame = 0;

function measure(): BrowserPlace[] {
  if (covers > 0) return [];
  const out: BrowserPlace[] = [];
  for (const [label, el] of viewports) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    out.push({ label, x: r.left, y: r.top, width: r.width, height: r.height });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

/** Measure on the next frame and send if anything moved. */
export function schedulePlacement() {
  if (!isDesktop() || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const places = measure();
    const next = JSON.stringify(places);
    if (next === sent) return;
    sent = next;
    void browserLayout(places).catch(() => {
      sent = "";
    });
  });
}
coverListeners.add(schedulePlacement);

/** Show the page `label` at this element while it is mounted and visible. */
export function usePagePlacement(
  label: string,
  element: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const el = element.current;
    if (!el) return;
    viewports.set(label, el);
    schedulePlacement();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(schedulePlacement);
    observer?.observe(el);
    window.addEventListener("resize", schedulePlacement);
    return () => {
      if (viewports.get(label) === el) viewports.delete(label);
      observer?.disconnect();
      window.removeEventListener("resize", schedulePlacement);
      schedulePlacement();
    };
  }, [label, element]);
}

/** For tests: forget the tab list and what was sent. */
export function resetBrowserState() {
  state = empty;
  viewports.clear();
  sent = "[]";
  cancelAnimationFrame(frame);
  frame = 0;
}
