import { useEffect, useSyncExternalStore } from "react";
import {
  localSupported,
  localCatalog,
  prepareLocal,
  removeLocal,
} from "./local";
import {
  defaultModelId,
  rememberModel,
  selectedModelId,
} from "./local-selection";
import { checkLocalAi } from "./useLocalAi";

type State =
  | { at: "absent" | "ready" | "verifying" }
  | { at: "downloading"; done: number; total: number }
  | { at: "failed"; code: string; resumable: boolean };
export type LocalModel = {
  id: string;
  name: string;
  base: string;
  quant: string;
  tunedBy?: string;
  tunedFor?: string;
  downloadBytes: number;
  memoryBytes: number;
  vramBytes?: number;
  contextTokens: number;
  thinks: boolean;
  vision: boolean;
  licence: string;
  sourceUrl: string;
  isDefault: boolean;
  state: State;
  fit: "good" | "slow" | "too-big" | "unknown";
};
export type Catalog = {
  models: LocalModel[];
  machine: {
    ramBytes?: number;
    vramBytes?: number;
    gpu?: string;
    freeDiskBytes?: number;
  };
};
type View = Catalog & { selectedId: string; code?: string };
let view: View = { models: [], selectedId: selectedModelId(), machine: {} };
const listeners = new Set<() => void>();
function publish(update: Partial<View>) {
  view = { ...view, ...update };
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
export const localModels = () => view;
const pending = new Map<string, AbortController>();
function update(id: string, state: State) {
  publish({
    models: view.models.map((m) => (m.id === id ? { ...m, state } : m)),
  });
}
let generation = 0;
export async function refreshModels() {
  if (!localSupported()) return;
  const request = ++generation;
  try {
    const next = await localCatalog();
    if (request !== generation) return;
    if (!next.models.some((m) => m.id === selectedModelId()))
      rememberModel(defaultModelId);
    publish({
      ...next,
      code: undefined,
      selectedId: selectedModelId(),
      models: next.models.map((m) => {
        const previous = view.models.find((old) => old.id === m.id);
        return previous &&
          (pending.has(m.id) ||
            (previous.state.at === "failed" && m.state.at !== "ready"))
          ? previous
          : m;
      }),
    });
  } catch {
    if (request === generation) publish({ code: "unavailable" });
  }
}
export function useLocalModels() {
  const current = useSyncExternalStore(subscribe, localModels);
  useEffect(() => {
    void refreshModels();
  }, []);
  return current;
}
function known(id: string) {
  const item = view.models.find((m) => m.id === id);
  if (!item) throw new Error("unknown_model");
  return item;
}
export function select(id: string) {
  known(id);
  rememberModel(id);
  publish({ selectedId: id });
  return checkLocalAi();
}
export function cancelDownload(id: string) {
  pending.get(id)?.abort();
}
export async function download(id: string) {
  const model = known(id);
  if (pending.has(id)) return;
  const c = new AbortController();
  pending.set(id, c);
  update(id, { at: "downloading", done: 0, total: model.downloadBytes });
  try {
    await prepareLocal(
      c.signal,
      (p) => {
        if (p.asset === "model" && p.state === "downloading")
          update(id, { at: "downloading", done: p.bytes, total: p.total });
        else if (p.state === "verifying") update(id, { at: "verifying" });
      },
      false,
      id,
    );
    update(id, { at: "ready" });
  } catch (e) {
    update(
      id,
      c.signal.aborted
        ? { at: "absent" }
        : {
            at: "failed",
            code: /disk space/i.test(String(e))
              ? "disk"
              : /verification/i.test(String(e))
                ? "verification"
                : "download",
            resumable: false,
          },
    );
  } finally {
    pending.delete(id);
    await refreshModels();
    if (id === selectedModelId()) await checkLocalAi();
  }
}
export async function remove(id: string) {
  known(id);
  cancelDownload(id);
  try {
    await removeLocal(id);
    update(id, { at: "absent" });
    await refreshModels();
    if (id === selectedModelId()) await checkLocalAi();
  } catch {
    update(id, { at: "failed", code: "remove", resumable: false });
  }
}
