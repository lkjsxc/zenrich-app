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
/** Copy files into the zip at `target`. On a stop the zip keeps its texts. */
export async function addHeldFiles(
  target: string,
  files: HeldFile[],
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  for (let i = 0; i < files.length; i += 1500) {
    signal.throwIfAborted();
    const job = crypto.randomUUID();
    await call("export-files", {
      job,
      target,
      files: files
        .slice(i, i + 1500)
        .map((f) => ({ ...place(f), name: f.name })),
    });
    let stopping = false;
    for (;;) {
      if (signal.aborted && !stopping) {
        stopping = true;
        await call("cancel", { job });
      }
      const s = await call<Status>("status", { job });
      if (s.state === "running") progress(s.stage ?? "Adding files…");
      else if (s.state === "done") break;
      else if (signal.aborted) signal.throwIfAborted();
      else throw new Error(s.error || "The files could not be added.");
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
