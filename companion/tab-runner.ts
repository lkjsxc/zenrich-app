/**
 * Study runner for a desktop university tab. The desktop app evaluates this
 * bundle in Zenrich's own isolated JavaScript world of the tab; the page
 * world can neither see nor call it, and the page still has no IPC.
 *
 * The workspace drives it by evaluating `receive(message)` and polling
 * `take()` in the same world. Checkpoints and AI requests become correlated
 * requests in the outbox; the workspace answers each with a reply. Globals of
 * a world end with its document, so a navigation ends this runner and the
 * workspace resumes from the saved checkpoint.
 */
import { z } from "zod";
import { StudyDOM, chapterPath, lessons } from "./study-dom";
import { CourseRunner } from "./course-runner";
import {
  STUDY_VERSION,
  coursePath,
  runRecordSchema,
  type RunRecord,
} from "../src/study/model";
import type { Solution } from "../src/ai/study";
import { MAX_PICTURES, type PictureSource } from "../src/ai/pictures";

type Request =
  | { type: "save"; record: RunRecord }
  | { type: "solve"; quiz: unknown; pictures: PictureSource[] };
export type Outgoing =
  | (Request & { id: string })
  | { type: "progress"; record: RunRecord; running: boolean };

type Pending = {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
};

const REPLY_MS = 15000;

export function createTabRunner(doc: Document = document) {
  const dom = new StudyDOM(doc);
  let outbox: Outgoing[] = [];
  const waiting = new Set<() => void>();
  const enqueue = (event: Outgoing) => {
    outbox.push(event);
    for (const wake of waiting) wake();
  };
  const pending = new Map<string, Pending>();
  const request = <T>(
    message: Request,
    signal?: AbortSignal,
    timeout = REPLY_MS,
  ) =>
    new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(new Error("Stopped."));
      const id = crypto.randomUUID();
      const abort = () => {
        pending.delete(id);
        clearTimeout(entry.timer);
        reject(new Error("Stopped."));
      };
      const entry: Pending = {
        resolve: (data) => {
          signal?.removeEventListener("abort", abort);
          resolve(data as T);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", abort);
          reject(error);
        },
        timer: timeout
          ? setTimeout(() => {
              pending.delete(id);
              signal?.removeEventListener("abort", abort);
              reject(
                new Error(
                  "Zenrichの応答がないため、止めました。続きの位置は保存してあります。「Resume saved run」を押してください。",
                ),
              );
            }, timeout)
          : undefined,
      };
      pending.set(id, entry);
      signal?.addEventListener("abort", abort, { once: true });
      enqueue({ ...message, id });
    });
  const runner = new CourseRunner(
    dom,
    (quiz, _record, signal, pictures) =>
      request<Solution>(
        { type: "solve", quiz, pictures: pictures.slice(0, MAX_PICTURES) },
        signal,
        0,
      ),
    (record) => request<RunRecord>({ type: "save", record }),
    (record, running) => {
      // Only the latest view of progress matters; requests keep their order.
      outbox = outbox.filter((m) => m.type !== "progress");
      enqueue({
        type: "progress",
        record: structuredClone(record),
        running,
      });
    },
  );
  const inspect = () => {
    const course = coursePath(doc.location.pathname);
    return {
      version: STUDY_VERSION,
      path: doc.location.pathname,
      course,
      chapter: chapterPath(doc.location.pathname),
      courseTitle:
        (course &&
          Array.from(doc.querySelectorAll<HTMLAnchorElement>("a[href]"))
            .find((a) => {
              try {
                return new URL(a.href).pathname === course;
              } catch {
                return false;
              }
            })
            ?.textContent?.trim()
            .slice(0, 500)) ||
        undefined,
      materialOpen: !!dom.scope(),
      items: lessons(doc),
      running: runner.running,
    };
  };
  const reply = z.object({
    id: z.string().max(100),
    data: z.unknown().optional(),
    error: z.string().max(1000).optional(),
  });
  return {
    runner,
    inspect,
    /** Requests, then the latest progress, since the previous take. */
    take() {
      const events = outbox;
      outbox = [];
      return { path: doc.location.pathname, running: runner.running, events };
    },
    /** Keep the native evaluation pending only while idle. The bounded
     * heartbeat also lets pause, navigation and closed-tab checks through
     * the native world's shared evaluation lock. */
    async next() {
      if (runner.running && !outbox.length)
        await new Promise<void>((resolve) => {
          const wake = () => {
            clearTimeout(timer);
            waiting.delete(wake);
            resolve();
          };
          const timer = setTimeout(wake, 400);
          waiting.add(wake);
        });
      return this.take();
    },
    /** For the native side: a JSON answer, with errors as data. */
    async call(message: { type?: unknown } & Record<string, unknown>) {
      try {
        return JSON.stringify({ ok: (await this.receive(message)) ?? null });
      } catch (e) {
        return JSON.stringify({
          error: (e instanceof Error ? e.message : String(e)).slice(0, 1000),
        });
      }
    },
    async receive(message: { type?: unknown } & Record<string, unknown>) {
      switch (message?.type) {
        case "hello":
        case "inspect":
          return inspect();
        case "prepare": {
          // A readable side list already gives the starting position.
          if (runner.running) throw new Error("A run is already active.");
          if (dom.scope() && !lessons(doc).length) {
            dom.close();
            const end = Date.now() + 15000;
            const signal = new AbortController().signal;
            while (dom.scope() && Date.now() < end) await dom.changed(signal);
          }
          return inspect();
        }
        case "start": {
          if (runner.running) throw new Error("A run is already active.");
          const record = runRecordSchema.parse(message.record);
          void runner.run(record, message.reconcile === true);
          return { started: true };
        }
        case "pause":
          runner.pause(
            String(
              message.reason ??
                "一時停止しました。続けるには「Resume saved run」を押してください。",
            ).slice(0, 1000),
            message.stopped === true,
          );
          return { paused: true };
        case "reply": {
          const m = reply.parse(message);
          const entry = pending.get(m.id);
          if (!entry) return { stale: true };
          pending.delete(m.id);
          clearTimeout(entry.timer);
          if (m.error !== undefined) entry.reject(new Error(m.error));
          else entry.resolve(m.data);
          return { delivered: true };
        }
        default:
          throw new Error("Unknown runner request.");
      }
    },
  };
}
