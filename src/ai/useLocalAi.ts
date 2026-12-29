import { selectedModelId } from "./local-selection";
import { useEffect, useSyncExternalStore } from "react";
import {
  localStatus,
  localSupported,
  prepareLocal,
  type LocalStatus,
} from "./local";

// One shared view of the local engine, so a download started in Settings keeps
// its progress and Cancel on every screen that shows it (Assistant, Study).
export type LocalAi = {
  /** Last answer from the helper; undefined until the first check returns. */
  status?: LocalStatus;
  checking: boolean;
  preparing: boolean;
  error: string;
};

let view: LocalAi = { checking: false, preparing: false, error: "" };
let control: AbortController | undefined;
const listeners = new Set<() => void>();
function set(next: Partial<LocalAi>) {
  view = { ...view, ...next };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function localAiMessage(e: unknown) {
  const message = e instanceof Error ? e.message : String(e);
  if (/local helper|native|disconnected|unavailable/i.test(message))
    return "Zenrich's local helper did not answer. Restart Zenrich and try again.";
  return message || "Local AI setup failed. Try again.";
}

export async function checkLocalAi() {
  if (view.checking || view.preparing) return;
  const model = selectedModelId();
  set({ checking: true, error: "" });
  try {
    const status = await localStatus();
    if (model === selectedModelId()) set({ status });
  } catch (e) {
    set({ error: localAiMessage(e) });
  } finally {
    set({ checking: false });
    if (model !== selectedModelId()) void checkLocalAi();
  }
}

/** Downloads and verifies the runtime and model, and with `vision` the part
 * that looks at pictures. Only on an explicit click. */
export async function setupLocalAi(vision = false) {
  if (view.preparing) return;
  const model = selectedModelId();
  const c = new AbortController();
  control = c;
  set({ preparing: true, error: "" });
  try {
    set({
      status: await prepareLocal(c.signal, (status) => set({ status }), vision),
    });
  } catch (e) {
    set({
      error: c.signal.aborted
        ? "Download stopped. Files that finished are kept; an unfinished file starts over next time."
        : localAiMessage(e),
    });
    // The last progress report is stale now; ask the helper what is on disk.
    set({ preparing: false });
    void checkLocalAi().then(() => {
      if (c.signal.aborted)
        set({
          error:
            "Download stopped. Files that finished are kept; an unfinished file starts over next time.",
        });
    });
  } finally {
    if (control === c) control = undefined;
    set({ preparing: false });
    if (model !== selectedModelId()) void checkLocalAi();
  }
}

export const cancelLocalAiSetup = () => control?.abort();

export function useLocalAi(enabled = true): LocalAi {
  const current = useSyncExternalStore(subscribe, () => view);
  useEffect(() => {
    if (enabled && localSupported() && !view.status && !view.error)
      void checkLocalAi();
  }, [enabled]);
  return current;
}

export const localAiReady = (ai: LocalAi) => ai.status?.state === "ready";
