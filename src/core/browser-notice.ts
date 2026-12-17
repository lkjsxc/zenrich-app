export type NoticeTone = "info" | "ok" | "warn" | "danger";
export interface BrowserNotice {
  tone: NoticeTone;
  title: string;
  detail: string;
}

/**
 * Turns the short status strings reported by the native browser into plain
 * English for students. The native strings stay the source of truth; unknown
 * text is shown as-is rather than guessed at.
 */
const known: Record<string, BrowserNotice> = {
  "Sign-in page": {
    tone: "info",
    title: "Sign in to continue",
    detail: "Sign in on this page. Zenrich never sees what you type there.",
  },
  "Opened an external link": {
    tone: "ok",
    title: "Opened in your system browser",
    detail: "That link is not a university page, so it opened outside Zenrich.",
  },
  "Blocked an external or sensitive link": {
    tone: "warn",
    title: "Link not opened",
    detail:
      "It points outside the university sites or carries sign-in details, so Zenrich kept it inside this browser.",
  },
  "Could not open popup": {
    tone: "warn",
    title: "A pop-up window could not open",
    detail:
      "Close another university tab or window and try the page again, or use Open in system browser.",
  },
  "Download blocked": {
    tone: "warn",
    title: "Download blocked",
    detail:
      "Zenrich only saves files that come from ZEN Study and the university sign-in pages.",
  },
  "Download folder unavailable": {
    tone: "danger",
    title: "Download could not start",
    detail:
      "Zenrich could not create the Downloads/Zenrich folder. Check that your Downloads folder is writable.",
  },
  "Downloading to Downloads/Zenrich": {
    tone: "info",
    title: "Downloading…",
    detail: "The file is being saved to Downloads/Zenrich.",
  },
  "Download saved to Downloads/Zenrich": {
    tone: "ok",
    title: "Download saved",
    detail: "Find the file in Downloads/Zenrich.",
  },
  "Download failed": {
    tone: "danger",
    title: "Download failed",
    detail: "Nothing was saved. Try the download again from the page.",
  },
};

export function describeBrowserStatus(status: string): BrowserNotice | null {
  const text = status.trim();
  if (!text) return null;
  return known[text] ?? { tone: "info", title: text, detail: "" };
}

/** Messages for failures of the workspace-to-browser commands. */
export function describeBrowserError(message: string): string {
  if (message === "Browser state unavailable.")
    return "Zenrich cannot read the browser's state right now. Open pages are not affected.";
  if (message === "Close a university tab first.")
    return "Twelve university pages are open. Close a tab, then try again.";
  return "That did not work. Try again, or close the tab and open the page again from the top bar.";
}
