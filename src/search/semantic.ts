import { liveQuery } from "dexie";
import type { ChatNote } from "../ai/chat";
import { embedLocal, prepareEmbeddings } from "../ai/local";
import { downloadCode } from "../ai/local-selection";
import { db } from "../core/db";
import type { Note } from "../core/schema";
import { enableSemantic, semanticEnabled } from "./preference";
import { useEffect, useSyncExternalStore } from "react";

// Changing the weights, document format or passage boundaries invalidates the cache.
const MODEL = "qwen3-embedding-0.6b-q8-370f27d7-v1";
export type IndexStatus = {
  at: "off" | "downloading" | "building" | "ready" | "failed";
  done: number;
  total: number;
  bytes: number;
  modelBytes: number;
  downloaded: number;
  code?: string;
};
let status: IndexStatus = {
  at: "off",
  done: 0,
  total: 0,
  bytes: 0,
  modelBytes: 639150592,
  downloaded: 0,
};
const listeners = new Set<() => void>();
export const indexStatus = () => status;
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function publish(change: Partial<IndexStatus>) {
  status = { ...status, ...change };
  listeners.forEach((fn) => fn());
}
export function useIndexStatus() {
  const snapshot = useSyncExternalStore(subscribe, indexStatus);
  useEffect(() => {
    if (semanticEnabled() && !watcher && !current) void start(false, false);
  }, []);
  return snapshot;
}

export function* passages(body: string) {
  let start = 0;
  while (start < body.length) {
    let end = Math.min(body.length, start + 640);
    if (end < body.length) {
      const newline = body.lastIndexOf("\n", end - 1);
      if (newline >= start + 320) end = newline + 1;
      else if (/[\uD800-\uDBFF]/.test(body[end - 1])) end--;
    }
    const text = body.slice(start, end);
    if (text.trim()) yield { start, end, text };
    if (end === body.length) break;
    // Prefer a whole transcript cue at the beginning of the next passage.
    const line = body.indexOf("\n", end - 96) + 1;
    start = line > 0 && line < end ? line : end - 64;
    if (/[\uDC00-\uDFFF]/.test(body[start])) start--;
  }
}
async function fingerprint(n: ChatNote) {
  const data = new TextEncoder().encode(
    JSON.stringify([n.course, n.title, n.body]),
  );
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}
function quantize(values: number[]) {
  const max = Math.max(...values.map(Math.abs));
  if (!max || !Number.isFinite(max)) throw new Error("invalid_embedding");
  return Int8Array.from(values, (v) => Math.round((v * 127) / max));
}
function cosine(a: ArrayLike<number>, b: ArrayLike<number>) {
  if (a.length !== b.length) return 0;
  let dot = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return dot / Math.sqrt(aa * bb) || 0;
}
const cached = (noteId: string) =>
  db.vectors
    .where("noteId")
    .equals(noteId)
    .filter((v) => v.model === MODEL);
const rowId = (id: string, start: number) => JSON.stringify([MODEL, id, start]);
async function index(notes: Note[], signal: AbortSignal) {
  const active = notes.filter((n) => !n.archivedAt && n.body.trim());
  const ids = new Set(active.map((n) => n.id));
  const total = active.reduce(
    (count, n) => count + Array.from(passages(n.body)).length,
    0,
  );
  let done = 0,
    bytes = 0;
  publish({ at: "building", total, done, bytes, code: undefined });
  await db.vectors
    .where("model")
    .equals(MODEL)
    .filter((v) => !ids.has(v.noteId))
    .delete();
  for (const n of active) {
    signal.throwIfAborted();
    const hash = await fingerprint(n);
    const parts = Array.from(passages(n.body));
    const existing = await cached(n.id).toArray();
    const known = new Map(
      existing.filter((v) => v.fingerprint === hash).map((v) => [v.start, v]),
    );
    if (known.size !== existing.length) {
      await cached(n.id).delete();
      known.clear();
    }
    for (let i = 0; i < parts.length; i += 8) {
      signal.throwIfAborted();
      const batch = parts.slice(i, i + 8);
      const missing = batch.filter((p) => !known.has(p.start));
      if (missing.length) {
        const inputs = missing.map((p) =>
          [
            n.course.slice(0, 64),
            n.title.slice(0, 80),
            p.text.replace(/^\[\d{2,3}:\d\d[–-]\d{2,3}:\d\d\] /gm, ""),
          ].join("\n"),
        );
        const vectors = await embedLocal(inputs, signal);
        signal.throwIfAborted();
        const rows = missing.map(({ start, end }, j) => ({
          id: rowId(n.id, start),
          noteId: n.id,
          model: MODEL,
          start,
          end,
          text: "",
          fingerprint: hash,
          values: quantize(vectors[j]),
        }));
        await db.transaction("rw", [db.notes, db.vectors], async () => {
          const live = await db.notes.get(n.id);
          signal.throwIfAborted();
          if (
            !live ||
            live.archivedAt ||
            live.body !== n.body ||
            live.title !== n.title ||
            live.course !== n.course
          )
            return;
          await db.vectors.bulkPut(rows);
        });
        rows.forEach((r) => known.set(r.start, r));
      }
      for (const p of batch) bytes += known.get(p.start)!.values.length;
      done += batch.length;
      if (!signal.aborted) publish({ done, bytes });
    }
  }
  if (!signal.aborted) publish({ at: "ready", done, total, bytes });
}

let watcher: { unsubscribe: () => void } | undefined;
let current: AbortController | undefined;
let settled: (() => void) | undefined;
function stop() {
  watcher?.unsubscribe();
  watcher = undefined;
  current?.abort();
  current = undefined;
  settled?.();
  settled = undefined;
}
export function pause() {
  enableSemantic(false);
  stop();
  publish({ at: "off", code: undefined });
}
async function start(download: boolean, clear: boolean) {
  stop();
  const init = (current = new AbortController());
  if (download) {
    publish({ at: "downloading", downloaded: 0, code: undefined });
    try {
      await prepareEmbeddings(init.signal, (p) => {
        if (!init.signal.aborted && p.asset === "model")
          publish({ downloaded: p.bytes });
      });
    } catch (error) {
      if (!init.signal.aborted)
        publish({ at: "failed", code: downloadCode(error) });
      return;
    }
    if (init.signal.aborted) return;
  }
  publish({ at: "building", code: undefined });
  try {
    init.signal.throwIfAborted();
    if (clear) await db.vectors.where("model").equals(MODEL).delete();
    init.signal.throwIfAborted();
    enableSemantic(true);
    await new Promise<void>((resolve) => {
      settled = resolve;
      const finish = () => {
        resolve();
        if (settled === resolve) settled = undefined;
      };
      watcher = liveQuery(() => db.notes.toArray()).subscribe({
        next(notes) {
          current?.abort();
          const control = (current = new AbortController());
          void index(notes, control.signal)
            .catch(() => {
              if (!control.signal.aborted)
                publish({ at: "failed", code: "index" });
            })
            .finally(() => {
              if (!control.signal.aborted) finish();
            });
        },
        error() {
          publish({ at: "failed", code: "storage" });
          finish();
        },
      });
    });
  } catch {
    if (!init.signal.aborted) publish({ at: "failed", code: "storage" });
  }
}
export const resume = () => start(true, false);
export const rebuild = () => start(true, true);

export type Related = {
  noteId: string;
  start: number;
  end: number;
  score: number;
};
export async function related(
  notes: readonly ChatNote[],
  query: string,
  signal: AbortSignal,
  limit: number,
) {
  if (!semanticEnabled() || !notes.length || !query.trim()) return [];
  if (!watcher && !current) void start(false, false);
  const results: Related[] = [];
  try {
    if (!(await db.vectors.where("model").equals(MODEL).count())) return [];
    const [q] = await embedLocal(
      [
        "Instruct: Given a question, retrieve relevant passages from course materials that answer it\nQuery: " +
          query.slice(0, 640),
      ],
      signal,
    );
    // Bound the resident index to one note, and never search any page
    // outside this request's library snapshot (including a removed attachment).
    for (const note of notes) {
      signal.throwIfAborted();
      const data = await cached(note.id).toArray();
      if (!data.length) continue;
      const hash = await fingerprint(note);
      for (const row of data) {
        if (
          row.fingerprint !== hash ||
          row.start === undefined ||
          row.end === undefined
        )
          continue;
        const score = cosine(q, row.values);
        if (score >= 0.35)
          results.push({
            noteId: note.id,
            start: row.start,
            end: row.end,
            score,
          });
      }
      if (results.length > 2 * limit) {
        results.sort((a, b) => b.score - a.score);
        results.length = limit;
      }
    }
    return results.sort((a, b) => b.score - a.score).slice(0, limit);
  } catch {
    signal.throwIfAborted();
    return [];
  }
}
