import { useEffect } from "react";
import { browserVolume, isDesktop } from "./desktop-browser";
import type { Settings } from "./schema";

/** What is heard, 0–1; undefined until the student first chooses. */
export const heardVolume = (v: Settings["videoVolume"]) =>
  v && (v.muted ? 0 : v.level);

let sent: number | undefined, sending: Promise<void> | undefined;
/** One request at a time; a drag ends on its last value. */
function send(next: number | undefined) {
  if (sent === next) return;
  sent = next;
  sending ??= (async () => {
    let done: number | undefined;
    do {
      done = sent;
      await browserVolume(done ?? null).catch(() => {});
    } while (done !== sent);
    sending = undefined;
  })();
}

/**
 * Tells the desktop app the saved volume at start and after each change; it
 * gives it to the open Study tabs and to every page they load later. With
 * nothing saved, Study's players are left as they are.
 */
export function useVideoVolume(saved: Settings["videoVolume"]) {
  const heard = heardVolume(saved);
  useEffect(() => {
    if (isDesktop()) send(heard);
  }, [heard]);
}

/** For tests: a new start of the app. */
export const resetVideoVolume = () => {
  sent = undefined;
};
