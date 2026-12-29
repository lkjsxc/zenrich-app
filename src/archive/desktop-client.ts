import { desktopChanges } from "../core/desktop-changes";
import { db } from "../core/db";
import type { DesktopTask } from "./desktop-runtime";
import { isDesktop } from "../core/desktop-browser";

type Status = {
  running: boolean;
  progress: string;
  archiveId?: string;
  error?: string;
};
let active: { token: string; archiveId?: string; course?: string } | undefined;
/** A collection, or a background transcript pass for its course, is running. */
export const desktopCollectionActive = (id: string, course?: string) =>
  !!active &&
  (active.archiveId === id || (!!course && active.course === course));
/** The single collector slot is taken (collection, transcription or sync). */
export const desktopTaskBusy = () => !!active;
const idleListeners = new Set<() => void>();
export function collectorIdle(signal: AbortSignal, ms = 120000) {
  return new Promise<boolean>((resolve, reject) => {
    signal.throwIfAborted();
    if (!active) return resolve(true);
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      idleListeners.delete(finish);
      if (signal.aborted) reject(signal.reason);
      else resolve(!active);
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    idleListeners.add(finish);
  });
}
async function invoke<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const api = await import("@tauri-apps/api/core");
  return api.invoke(command, args);
}
export async function desktopCollectionSupported() {
  return (
    isDesktop() &&
    invoke<boolean>("desktop_collection_supported").catch(() => false)
  );
}
export async function stopDesktopCollection() {
  if (active) await invoke("desktop_collection_stop", { token: active.token });
}
export async function desktopTask(
  task: DesktopTask,
  signal?: AbortSignal,
  progress?: (s: string) => void,
) {
  if (active)
    throw new Error(
      "Zenrich is already collecting or transcribing. Try again when it finishes.",
    );
  signal?.throwIfAborted();
  const token = crypto.randomUUID();
  active = {
    token,
    archiveId: task.kind === "collect" ? task.id : undefined,
    course:
      task.kind === "follow"
        ? task.course
        : task.kind === "lecture"
          ? task.movie.split("/")[2]
          : undefined,
  };
  let started = false;
  const abort = () => {
    if (started) void stopDesktopCollection().catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });
  const changes = await desktopChanges("collection-changed");
  try {
    signal?.throwIfAborted();
    await invoke("desktop_collection_start", { token, task });
    started = true;
    if (signal?.aborted) abort();
    for (;;) {
      const status = await invoke<Status>("desktop_collection_status", {
        token,
      });
      progress?.(status.progress);
      if (!status.running) {
        if (status.error) throw new Error(status.error);
        return status.archiveId;
      }
      await changes.wait();
    }
  } finally {
    changes.stop?.();
    signal?.removeEventListener("abort", abort);
    active = undefined;
    for (const idle of idleListeners) idle();
  }
}
export async function discoverDesktopCourse(
  course: string,
  signal: AbortSignal,
  progress: (s: string) => void,
  preferredId?: string,
) {
  const id = await desktopTask(
    { kind: "discover", course, preferredId },
    signal,
    progress,
  );
  const archive = id ? await db.courseArchives.get(id) : undefined;
  if (!archive) throw new Error("Collection was not saved.");
  return archive;
}
