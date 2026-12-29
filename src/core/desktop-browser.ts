const universityHosts = new Set([
  "nnn.ed.nico",
  "www.nnn.ed.nico",
  "portal.zen.ac.jp",
  "account.nicovideo.jp",
  "zen.ac.jp",
  "auth.zenid.jp",
  "zenid.jp",
]);

export const isDesktop = () => "__TAURI_INTERNALS__" in window;

export function isUniversityAddress(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      universityHosts.has(url.hostname)
    );
  } catch {
    return false;
  }
}

export async function openExternal(url: string): Promise<void> {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

/**
 * One embedded university page (`tab`) or a page-opened pop-up window
 * (`popup`). Addresses are sanitized by the native side: no sign-in URLs,
 * queries, fragments or signed paths reach the workspace.
 */
export interface UniversityBrowserView {
  label: string;
  kind: "tab" | "popup";
  address: string;
  title: string;
  loading: boolean;
  status: string;
  /** The last file this page saved to Downloads/Zenrich (never its path). */
  download?: SavedDownload | null;
  /** The tab's volume, 0–1, kept while it is muted (unset: 1). */
  volume?: number;
  muted?: boolean;
}
export interface SavedDownload {
  id: number;
  name: string;
}
export interface UniversityTabs {
  tabs: UniversityBrowserView[];
  /** The tab shown in the browser area, when that area is visible. */
  active: string | null;
}
export type BrowserActionName =
  "back" | "forward" | "reload" | "activate" | "focus" | "close" | "external";

/** Browser shortcuts the workspace carries out (see browser/keys.rs). */
export type BrowserShortcut =
  | "new-tab"
  | "close-tab"
  | "next-tab"
  | "previous-tab"
  | "back"
  | "forward"
  | "reload";

/**
 * Shortcuts pressed while a university page has keyboard focus: the page
 * gets the keys, so the desktop app catches them and tells the workspace.
 * Returns the unsubscribe function.
 */
export function onBrowserShortcut(
  /** `label`: the tab whose page had the keys (none from a menu or pop-up). */
  handle: (shortcut: BrowserShortcut, label: string | null) => void,
): () => void {
  if (!isDesktop()) return () => {};
  let stop: (() => void) | undefined;
  let stopped = false;
  void import("@tauri-apps/api/event")
    .then(({ listen }) =>
      listen<{ shortcut: BrowserShortcut; label: string | null }>(
        "browser-shortcut",
        (e) => handle(e.payload.shortcut, e.payload.label ?? null),
      ),
    )
    .then((unlisten) => {
      if (stopped) unlisten();
      else stop = unlisten;
    })
    .catch(() => {});
  return () => {
    stopped = true;
    stop?.();
  };
}

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}
export const browserViews = () => invoke<UniversityTabs>("browser_views");
/** Open a new tab, which is shown. Returns its label. */
export const browserOpen = (url: string) =>
  invoke<string>("browser_open", { url });
export const browserAction = (label: string, action: BrowserActionName) =>
  invoke<void>("browser_action", { label, action });
/** Bytes of a download this session saved, for importing into Library. */
export const browserDownloadRead = (id: number) =>
  invoke<ArrayBuffer>("browser_download_read", { id });
/** "Save page" read of a tab (see browser/capture.rs). */
export interface PageCapture {
  title: string;
  /** The selected passage; empty when nothing is selected. */
  text: string;
  /** Public address only, as shown in the address bar. */
  url: string;
  site: "study" | "portal";
  mediaTime?: number;
}
export const browserCapture = (label: string) =>
  invoke<PageCapture>("browser_capture", { label });
/**
 * Volume, 0–1, of one tab (its label), of "all" open and new tabs, or of new
 * tabs only ("start"). Without `muted`, each tab stays muted or not.
 */
export const browserVolume = (
  target: string,
  volume: number,
  muted?: boolean,
) => invoke<void>("browser_volume", { target, volume, muted: muted ?? null });
/** One shown tab and its tile's viewport, in CSS (logical) pixels. */
export interface BrowserPlace {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
/** Where each shown tab goes; every tab not listed is hidden. */
export const browserLayout = (places: BrowserPlace[]) =>
  invoke<void>("browser_layout", { places });
