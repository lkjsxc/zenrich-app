// AI requests in progress, and what their forms hold. Both live outside
// React, so a request goes on while the student looks at another view and its
// answer is there on return. Like the chat (assistant-session.ts), they last
// as long as the workspace window and are never written to storage, because
// they quote private course material.
import { useSyncExternalStore } from "react";

export type Run = {
  control: AbortController;
  startedAt: number;
  /** Where it was sent; the choice in Settings can change meanwhile. */
  local: boolean;
};

const runs = new Map<string, Run>();
const held = new Map<string, unknown>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The request running under this name, if any. */
export function useRun(key: string) {
  return useSyncExternalStore(subscribe, () => runs.get(key));
}
/** Registers a request, or returns undefined while one is still running. */
export function beginRun(key: string, local: boolean): Run | undefined {
  if (runs.has(key)) return;
  const run = { control: new AbortController(), startedAt: Date.now(), local };
  runs.set(key, run);
  changed();
  return run;
}
export function endRun(key: string, run: Run) {
  if (runs.get(key) !== run) return;
  runs.delete(key);
  changed();
}

/** useState under a name: the value outlives the view. */
export function useHeld<T>(key: string, initial: T) {
  const value = useSyncExternalStore(subscribe, () =>
    held.has(key) ? (held.get(key) as T) : initial,
  );
  const set = (next: T | ((now: T) => T)) => {
    const now = held.has(key) ? (held.get(key) as T) : initial;
    held.set(
      key,
      typeof next === "function" ? (next as (now: T) => T)(now) : next,
    );
    changed();
  };
  return [value, set] as const;
}

/** Stops every request and drops what the forms held. */
export function forgetRuns() {
  for (const run of runs.values()) run.control.abort();
  runs.clear();
  held.clear();
  changed();
}
