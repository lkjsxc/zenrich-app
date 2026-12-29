import { useSyncExternalStore } from "react";

type Task = {
  key: string;
  kind: "chat" | "summary" | "cards" | "quiz" | "other";
  lane: "local" | "online";
};
export type AiJob = Task & {
  id: string;
  state: "queued" | "running";
  ahead: number;
  queuedAt: number;
  startedAt?: number;
};
type Entry = {
  job: AiJob;
  control: AbortController;
  start: () => void;
};

// The workspace owns jobs. No component, saved data or queue snapshot holds
// the prompt, answer, or provider credentials.
const lanes: Record<Task["lane"], Entry[]> = { local: [], online: [] };
const listeners = new Set<() => void>();
let snapshot: AiJob[] = [];
export const jobs = () => snapshot;
function publish() {
  snapshot = Object.values(lanes).flatMap((lane) =>
    lane.map(({ job }, ahead) => ({ ...job, ahead })),
  );
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useJobs() {
  return useSyncExternalStore(subscribe, jobs);
}
export function useJob(key: string) {
  return useJobs().find((job) => job.key === key);
}
export function cancelJob(id: string) {
  for (const lane of Object.values(lanes))
    lane.find((entry) => entry.job.id === id)?.control.abort();
}

// Pass ownership down from an entire operation to its requests, even when
// a timeout or an agent adds a cancellation source. A sibling request with
// the same original caller signal must still queue.
const owners = new WeakMap<AbortSignal, Entry>();
export function jobSignal(signal: AbortSignal, extra: AbortSignal) {
  const child = AbortSignal.any([signal, extra]);
  const owner = owners.get(signal);
  if (owner) owners.set(child, owner);
  return child;
}
export async function enqueueJob<T>(
  task: Task,
  parent: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  parent.throwIfAborted();
  const lane = lanes[task.lane];
  if (lane.length && owners.get(parent) === lane[0]) return work(parent);
  const control = new AbortController();
  const signal = AbortSignal.any([parent, control.signal]);
  return new Promise<T>((resolve, reject) => {
    const job: AiJob = {
      ...task,
      id: crypto.randomUUID(),
      queuedAt: Date.now(),
      state: "queued",
      ahead: lane.length,
    };
    const finish = () => {
      signal.removeEventListener("abort", abort);
      owners.delete(signal);
      const i = lane.indexOf(entry);
      if (i < 0) return;
      lane.splice(i, 1);
      if (i === 0 && lane.length) lane[0].start();
      else publish();
    };
    const abort = () => {
      if (job.state === "queued") {
        finish();
        reject(signal.reason);
      }
    };
    const entry: Entry = {
      job,
      control,
      start: () => {
        job.state = "running";
        job.startedAt = Date.now();
        owners.set(signal, entry);
        publish();
        void (async () => {
          try {
            signal.throwIfAborted();
            const result = await work(signal);
            signal.throwIfAborted();
            resolve(result);
          } catch (e) {
            reject(e);
          } finally {
            finish();
          }
        })();
      },
    };
    signal.addEventListener("abort", abort, { once: true });
    lane.push(entry);
    if (lane.length === 1) entry.start();
    else publish();
  });
}
