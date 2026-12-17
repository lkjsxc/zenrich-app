// Native-initiated bridge in the packaged, hidden local collector only.
// The visible workspace never receives raw Study responses or signed URLs.
export type DesktopTask =
  | { kind: "discover"; course: string; preferredId?: string }
  | { kind: "collect"; id: string }
  | { kind: "courses" }
  | { kind: "deadlines" }
  | { kind: "transcribe"; note: string; restart?: boolean }
  | { kind: "prepareSpeech" }
  | { kind: "follow"; course: string; run?: string }
  | { kind: "quizContext"; run: string; quiz: unknown };

type Reply = { value?: unknown; error?: string };
const queue: Record<string, unknown>[] = [];
const pending = new Map<
  number,
  { resolve: (value: any) => void; reject: (error: Error) => void }
>();
let next = 0;
let enabled = false;
export const isPrivateCollector = () => enabled;

export function rpc<T = any>(
  op: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (!enabled)
    return Promise.reject(new Error("Private collector is not available."));
  const id = ++next;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    queue.push({ op, id, args });
  });
}

export function installDesktopRuntime(
  work: (
    task: DesktopTask,
    signal: AbortSignal,
    progress: (message: string) => void,
  ) => Promise<string | undefined>,
) {
  if (
    !("__TAURI_INTERNALS__" in window) ||
    location.pathname !== "/archive-runtime.html"
  )
    return;
  enabled = true;
  const controller = new AbortController();
  let started = false;
  const bridge = {
    take: () => queue.shift() ?? null,
    resolve(id: number, reply: Reply) {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (reply.error) request.reject(new Error(reply.error));
      else request.resolve(reply.value);
    },
    stop: () => controller.abort(),
    start(task: DesktopTask) {
      if (started) return;
      started = true;
      const progress = (message: string) =>
        queue.push({ op: "progress", message: privateText(message) });
      void work(task, controller.signal, progress).then(
        (archiveId) => queue.push({ op: "finish", archiveId }),
        (e) =>
          queue.push({
            op: "finish",
            error: privateText(
              e instanceof Error ? e.message : "Collection paused.",
            ),
          }),
      );
    },
  };
  Object.defineProperty(window, "__zenrichArchive", { value: bridge });
  queue.push({ op: "ready" });
}

export async function desktopRead(
  url: string,
  signal: AbortSignal,
  range?: { start: number; length: number },
): Promise<Response> {
  signal.throwIfAborted();
  const meta = await rpc<{
    id: number;
    status: number;
    url: string;
    headers: Record<string, string>;
  }>("get", { url, range });
  const close = () => {
    void rpc("close", { id: meta.id }).catch(() => {});
  };
  if (signal.aborted) {
    close();
    signal.throwIfAborted();
  }
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const abort = () => {
    try {
      controller?.error(signal.reason);
    } catch {
      /* Stream already closed. */
    }
    close();
  };
  const clear = () => signal.removeEventListener("abort", abort);
  const body = [204, 205, 304].includes(meta.status)
    ? null
    : new ReadableStream<Uint8Array>(
        {
          start(c) {
            controller = c;
            signal.addEventListener("abort", abort, { once: true });
          },
          async pull(c) {
            try {
              signal.throwIfAborted();
              const part = await rpc<{ done: boolean; data?: string }>("read", {
                id: meta.id,
              });
              signal.throwIfAborted();
              if (part.done) {
                clear();
                c.close();
              } else
                c.enqueue(
                  Uint8Array.from(atob(part.data ?? ""), (s) =>
                    s.charCodeAt(0),
                  ),
                );
            } catch (error) {
              clear();
              close();
              if (!signal.aborted) c.error(error);
            }
          },
          cancel() {
            clear();
            close();
          },
        },
        { highWaterMark: 0 },
      );
  const response = new Response(body, {
    status: meta.status,
    headers: meta.headers,
  });
  Object.defineProperty(response, "url", { value: meta.url });
  return response;
}

/** Do not persist signed network links even when a source's visible text
 * contains them. Stable course links are handled separately by the runner. */
export function privateText(text: string): string {
  if (!enabled) return text;
  return text.replace(/https?:\/\/[^\s<>"']+/gi, (value) => {
    try {
      const url = new URL(value);
      return url.origin;
    } catch {
      return "[link omitted]";
    }
  });
}
export function privateSource(
  url: string,
  courseId: string,
  chapterId: string,
): string {
  if (!enabled)
    return url.startsWith("data:") ? url.split(",")[0] : url.split("?")[0];
  return `https://www.nnn.ed.nico/courses/${courseId}/chapters/${chapterId}`;
}
export function privateHtml(text: string, extractedText: string): string {
  if (!enabled) return text;
  // HTML may embed signed URLs in markup, scripts or hidden attributes. Keep
  // complete extracted text, not the credential-bearing original markup.
  const document = new DOMParser().parseFromString(
    "<html><body><pre></pre></body></html>",
    "text/html",
  );
  document.querySelector("pre")!.textContent = privateText(extractedText);
  return document.documentElement.outerHTML;
}
