import Dexie, { liveQuery, type EntityTable } from "dexie";
import { endpoint, isLoopback } from "./endpoint";

type Entry = { id: string; base: string; key: string; revision: string };
export type KeyState =
  | "Loading"
  | "Saved"
  | "Session only"
  | "Not set"
  /** A server on this computer without a key of its own; it may need none. */
  | "Optional"
  | "Re-enter key"
  | "Storage unavailable";

// Deliberately separate from the workspace database and its portable exports.
// This is browser-profile storage, not encryption or an OS keychain.
export class CredentialStore {
  readonly database: Dexie & { keys: EntityTable<Entry, "id"> };
  private saved = new Map<string, Entry>();
  private memory = new Map<string, Entry>();
  private blocked = new Set<string>();
  private listeners = new Set<() => void>();
  private invalidators = new Set<(id: string) => void>();
  private subscription?: { unsubscribe(): void };
  private loading?: Promise<void>;
  private ready = false;
  private failed = false;
  private revision = 0;
  constructor(name = "zenrich-credentials") {
    this.database = new Dexie(name) as typeof this.database;
    this.database.version(1).stores({ keys: "id" });
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  snapshot = () => this.revision;
  onInvalidate(fn: (id: string) => void) {
    this.invalidators.add(fn);
    return () => {
      this.invalidators.delete(fn);
    };
  }
  private changed() {
    this.revision++;
    this.listeners.forEach((fn) => fn());
  }
  private invalidate(id: string) {
    this.invalidators.forEach((fn) => fn(id));
  }
  private accept(entries: Entry[]) {
    const next = new Map(entries.map((entry) => [entry.id, entry]));
    for (const id of new Set([...this.saved.keys(), ...next.keys()])) {
      const before = this.saved.get(id),
        after = next.get(id);
      if (before?.revision === after?.revision) continue;
      const current = this.memory.get(id);
      if (
        current &&
        (!after || after.base !== current.base || after.key !== current.key)
      )
        this.invalidate(id);
      if (after && !this.blocked.has(id)) this.memory.set(id, after);
      else this.memory.delete(id);
    }
    this.saved = next;
    this.ready = true;
    this.failed = false;
    this.changed();
  }
  async restore() {
    if (!this.loading)
      this.loading = this.refresh().catch((e) => {
        this.loading = undefined;
        throw e;
      });
    await this.loading;
    if (!this.subscription)
      this.subscription = liveQuery(() =>
        this.database.keys.toArray(),
      ).subscribe({
        next: (entries) => this.accept(entries),
        error: () => {
          this.failed = true;
          this.changed();
        },
      });
  }
  async refresh() {
    try {
      this.accept(await this.database.keys.toArray());
    } catch {
      this.failed = true;
      this.ready = true;
      this.changed();
      throw new Error(
        "Saved connections could not be read. Retry, or use a key for this session.",
      );
    }
  }
  key(id: string, base: string) {
    const entry = this.memory.get(id);
    return entry?.base === endpoint(base) && !this.blocked.has(id)
      ? entry.key
      : "";
  }
  boundIds(key: string, base: string) {
    const normalized = endpoint(base);
    return [...this.memory.values()]
      .filter((e) => e.key === key && e.base === normalized)
      .map((e) => e.id);
  }
  has(id: string) {
    return !!this.memory.get(id)?.key && !this.blocked.has(id);
  }
  status(id: string, base: string): KeyState {
    let normalized: string;
    try {
      normalized = endpoint(base);
    } catch {
      return "Re-enter key";
    }
    if (this.blocked.has(id)) return "Storage unavailable";
    const entry = this.memory.get(id);
    if (entry?.base === normalized)
      return this.saved.get(id)?.revision === entry.revision
        ? "Saved"
        : "Session only";
    const local = isLoopback(normalized);
    if (!local && (entry || this.saved.has(id))) return "Re-enter key";
    if (!this.ready) return "Loading";
    if (this.failed) return "Storage unavailable";
    return local ? "Optional" : "Not set";
  }
  useSession(id: string, base: string, key: string) {
    const value = key.trim(),
      previous = this.memory.get(id);
    const normalized = value ? endpoint(base) : "";
    if (previous && (previous.key !== value || previous.base !== normalized))
      this.invalidate(id);
    this.blocked.delete(id);
    if (value)
      this.memory.set(id, {
        id,
        base: normalized,
        key: value,
        revision: crypto.randomUUID(),
      });
    else this.memory.delete(id);
    this.changed();
  }
  async save(id: string, base: string, key = "") {
    await this.restore();
    const normalized = endpoint(base),
      value = key.trim() || this.key(id, normalized);
    if (!value)
      throw new Error(
        "Enter a key for this endpoint before saving the connection.",
      );
    const entry = {
      id,
      base: normalized,
      key: value,
      revision: crypto.randomUUID(),
    };
    try {
      await this.database.keys.put(entry);
    } catch {
      throw new Error(
        "The key was not saved. Check browser storage and try again.",
      );
    }
    this.blocked.delete(id);
    await this.refresh();
  }
  async remove(id: string) {
    this.blocked.add(id);
    this.memory.delete(id);
    this.invalidate(id);
    this.changed();
    try {
      await this.database.keys.delete(id);
      await this.refresh();
      this.blocked.delete(id);
      this.changed();
    } catch {
      throw new Error(
        "The key is disabled in this window, but could not be deleted from browser storage. Retry deletion.",
      );
    }
  }
  close() {
    this.subscription?.unsubscribe();
    this.subscription = undefined;
    this.memory.clear();
    this.database.close();
  }
}
export const credentials = new CredentialStore();
