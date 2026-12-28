import { isDesktop } from "./desktop-browser";
import type { HeldFile } from "./course-export";

async function call<T>(method: string, params: Record<string, unknown>) {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>("desktop_export", { method, params });
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  }
}
const place = ({ folder, file }: HeldFile) => ({ folder, file });

/** The saved size of each file in bytes, 0 for one that is not kept here. */
export async function heldSizes(files: HeldFile[]): Promise<number[]> {
  if (!files.length || !isDesktop()) return files.map(() => 0);
  const sizes: number[] = [];
  // One request must stay under the helper's 1 MB message limit.
  for (let i = 0; i < files.length; i += 2000)
    sizes.push(
      ...(
        await call<{ sizes: number[] }>("export-sizes", {
          files: files.slice(i, i + 2000).map(place),
        })
      ).sizes,
    );
  return sizes;
}

type Status = {
  state: string;
  stage?: string;
  error?: string;
  result?: { files: number; missing: number };
};
export type Added = {
  /** Files now in the zip, and files that were no longer saved here. */
  files: number;
  missing: number;
  /** Why it ended early. The zip keeps the files counted above... */
  stopped?: boolean;
  error?: string;
  /** ...unless the helper itself was lost: then the zip may be damaged. */
  lost?: boolean;
};
/**
 * Copy files into the zip at `target`, some at a time. After an error or a
 * stop the helper puts the zip back as it was before the files at hand.
 */
export async function addHeldFiles(
  target: string,
  files: HeldFile[],
  signal: AbortSignal,
  progress: (message: string) => void,
): Promise<Added> {
  const added: Added = { files: 0, missing: 0 };
  for (let i = 0; i < files.length; i += 1500) {
    if (signal.aborted) return { ...added, stopped: true };
    const job = crypto.randomUUID();
    const batch = files.slice(i, i + 1500);
    let s: Status;
    try {
      await call("export-files", {
        job,
        target,
        files: batch.map((f) => ({ ...place(f), name: f.name })),
      });
      let stopping = false;
      for (;;) {
        if (signal.aborted && !stopping) {
          stopping = true;
          // If this fails, the next status says what became of the helper.
          await call("cancel", { job }).catch(() => {});
        }
        s = await call<Status>("status", { job });
        if (s.state !== "running") break;
        progress(s.stage ?? "Adding files…");
        await new Promise((r) => setTimeout(r, 300));
      }
    } catch (e) {
      // Ends a helper that is still there, so that nothing else writes.
      await call("status", { job }).catch(() => {});
      return { files: 0, missing: 0, lost: true, error: (e as Error).message };
    }
    if (s.state !== "done")
      return signal.aborted
        ? { ...added, stopped: true }
        : { ...added, error: s.error || "The files could not be added." };
    added.files += s.result?.files ?? batch.length;
    added.missing += s.result?.missing ?? 0;
  }
  return added;
}
