import {
  isUniversityAddress,
  type BrowserShortcut,
  type UniversityBrowserView,
} from "./desktop-browser";

export type Site = "study" | "portal" | "sign-in" | "other";

const signInHosts = new Set([
  "account.nicovideo.jp",
  "auth.zenid.jp",
  "zenid.jp",
  "zen.ac.jp",
]);

function parse(address: string): URL | null {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}

export function siteOf(address: string): Site {
  const host = parse(address)?.hostname ?? "";
  if (host === "www.nnn.ed.nico" || host === "nnn.ed.nico") return "study";
  if (host === "portal.zen.ac.jp") return "portal";
  if (signInHosts.has(host)) return "sign-in";
  return "other";
}

export const STUDY_ORIGIN = "https://www.nnn.ed.nico";
export const STUDY_HOME = STUDY_ORIGIN + "/home";
/** The university's own Portal sign-in entry; signed in, it lands on the Portal home. */
export const PORTAL_HOME =
  "https://portal.zen.ac.jp/uprx/ShibbolethAuthServlet";

/** A site's start page: opening it again should show the open tab, not reload it. */
export function isSiteHome(address: string): boolean {
  const url = parse(address);
  if (!url || url.search || url.hash) return false;
  const site = siteOf(address);
  if (site === "study") return url.pathname === "/home" || url.pathname === "/";
  if (site === "portal")
    return ["/", "/uprx/", "/uprx/ShibbolethAuthServlet"].includes(
      url.pathname,
    );
  return false;
}

export type OpenPlan = { kind: "show"; label: string } | { kind: "new" };

/**
 * How a university link opens. A site's home shows that site's open tab
 * (keeping the student's place); anything else opens a new tab.
 */
export function planOpen(url: string, tabs: UniversityBrowserView[]): OpenPlan {
  if (isSiteHome(url)) {
    const site = siteOf(url);
    const open = tabs.find(
      (t) => t.kind === "tab" && siteOf(t.address) === site,
    );
    if (open) return { kind: "show", label: open.label };
  }
  return { kind: "new" };
}

const studyParts: Record<string, string> = {
  movie: "Video",
  quiz: "Quiz",
  report: "Report",
  reference: "Reference",
  chapters: "Chapter",
};

/** A short name derived from the sanitized address, used until a page title arrives. */
export function addressName(address: string): string {
  const url = parse(address);
  if (!url) return "Opening…";
  const site = siteOf(address);
  if (site === "sign-in") return "Sign in";
  if (site === "portal") return "ZEN Portal";
  if (site === "study") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] !== "courses") return "ZEN Study";
    const kind = [...parts].reverse().find((p) => p in studyParts);
    return kind ? studyParts[kind] : "Course";
  }
  return url.hostname;
}

export function tabTitle(view: UniversityBrowserView): string {
  if (siteOf(view.address) === "sign-in") return "Sign in";
  return view.title.trim() || addressName(view.address);
}

export const SESSION_KEY = "zenrich-browser-session";
const SESSION_LIMIT = 12;

/** Tabs worth reopening later: Study and Portal pages only, never sign-in pages. */
export function sessionAddresses(tabs: UniversityBrowserView[]): string[] {
  const out: string[] = [];
  for (const tab of tabs) {
    if (tab.kind !== "tab" || !isUniversityAddress(tab.address)) continue;
    const site = siteOf(tab.address);
    if (site !== "study" && site !== "portal") continue;
    if (!out.includes(tab.address)) out.push(tab.address);
  }
  return out.slice(0, SESSION_LIMIT);
}

export function parseSession(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(value)) return [];
    return sessionAddresses(
      value
        .filter((v): v is string => typeof v === "string")
        .map((address, i) => ({
          label: String(i),
          kind: "tab" as const,
          address,
          title: "",
          loading: false,
          status: "",
        })),
    );
  } catch {
    return [];
  }
}

/** The tab to select after `step` from the current one, wrapping around. */
export function cycle(labels: string[], current: string | null, step: 1 | -1) {
  if (!labels.length) return null;
  const i = current ? labels.indexOf(current) : -1;
  if (i < 0) return labels[step === 1 ? 0 : labels.length - 1];
  return labels[(i + step + labels.length) % labels.length];
}

type Keys = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
>;

/**
 * The browser shortcut for a key press in the workspace. A focused page
 * catches the same keys natively (browser/keys.rs). Ctrl shortcuts refuse
 * Alt: AltGr arrives as Ctrl+Alt on Windows and types characters. On macOS
 * Option+arrow moves the caret by a word, so `mac` leaves it alone.
 */
export function shortcutFor(e: Keys, mac = false): BrowserShortcut | null {
  const key = e.key.toLowerCase();
  const command = (e.ctrlKey || e.metaKey) && !e.altKey;
  if (command && !e.shiftKey && key === "t") return "new-tab";
  if (command && !e.shiftKey && key === "w") return "close-tab";
  if ((command && key === "r") || (key === "f5" && !e.altKey)) return "reload";
  if (e.ctrlKey && !e.altKey && key === "tab")
    return e.shiftKey ? "previous-tab" : "next-tab";
  const alone = !mac && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
  if (alone && key === "arrowleft") return "back";
  if (alone && key === "arrowright") return "forward";
  return null;
}
