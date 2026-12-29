// The Assistant's conversation: one embedded study agent (Pi underneath) per
// AI destination, and the thread the student sees. Both live as long as the
// workspace window and are never written to storage, because they quote
// private course material.
import { useSyncExternalStore } from "react";
import type { Provider } from "../core/schema";
import {
  StudyAgent,
  type AgentEvent,
  type Answer,
  type ToolResult,
} from "./agent";
import type { Call } from "./agent/protocol";
import type { ChatFocus, ChatNote } from "./chat";
import { linesOf } from "./citations";
import { ProviderError } from "./providers";

export type ToolStep = {
  kind: "tool";
  call: Call;
  /** Read by Zenrich before the model starts (open lecture, pins, search). */
  automatic: boolean;
  result?: ToolResult;
};
/** Text the model wrote before deciding to look something up. */
export type NoteStep = { kind: "note"; text: string };
export type SteerStep = { kind: "steer"; text: string };
export type Step = ToolStep | NoteStep | SteerStep;

/** noteId → updatedAt of every page the run was allowed to read. */
export type Snapshot = ReadonlyMap<string, number>;

/** A file added to the conversation. Only its text is kept, never on disk. */
export type ChatFile = {
  id: string;
  name: string;
  size: number;
  status: "reading" | "ready" | "failed";
  progress?: string;
  error?: string;
  /** Pages and pictures in it where no text was found. */
  gaps?: number;
  /** Its text as a page the assistant can read and cite. */
  note?: ChatNote;
  /** The AI it went to with a message. Undefined while it waits in the box. */
  sentTo?: string;
};
/** Files one message can carry. */
export const MAX_FILES = 6;

export type Turn = {
  kind: "turn";
  id: number;
  question: string;
  /** Files added to this message. */
  files: { id: string; name: string; size: number }[];
  via: "ask" | "follow-up" | "steer";
  status: "running" | "queued" | "done" | "failed" | "stopped" | "dropped";
  steps: Step[];
  /** The answer as it streams in; replaced by `answer` at the end. */
  draft: string;
  thinking: string;
  thinkingStartedAt?: number;
  thinkingEndedAt?: number;
  step: number;
  answer?: Answer;
  error?: string;
  model: string;
  startedAt?: number;
  endedAt?: number;
  snapshot: Snapshot;
};
export type Divider = { kind: "divider"; id: number; text: string };
export type Entry = Turn | Divider;

export type AssistantState = {
  entries: Entry[];
  pins: string[];
  files: ChatFile[];
  /** Corrections waiting for the next request boundary. */
  steering: string[];
  busy: boolean;
  /** Messages the agent will send as conversation history. */
  memory: number;
};

const initial: AssistantState = {
  entries: [],
  pins: [],
  files: [],
  steering: [],
  busy: false,
  memory: 0,
};
let state = initial;
let agent: StudyAgent | undefined;
let agentKey = "";
let nextId = 1;
const listeners = new Set<() => void>();
let pending: ReturnType<typeof setTimeout> | undefined;

function notify() {
  clearTimeout(pending);
  pending = undefined;
  listeners.forEach((l) => l());
}
// Streaming deltas arrive per token: repaint at most about 30 times a second.
function notifySoon() {
  pending ??= setTimeout(notify, 33);
}
function set(next: Partial<AssistantState>, soon = false) {
  state = { ...state, ...next };
  if (soon) notifySoon();
  else notify();
}
function update(id: number, change: (t: Turn) => Partial<Turn>, soon = false) {
  set(
    {
      entries: state.entries.map((e) =>
        e.kind === "turn" && e.id === id ? { ...e, ...change(e) } : e,
      ),
    },
    soon,
  );
}
const turn = (id: number) =>
  state.entries.find((e): e is Turn => e.kind === "turn" && e.id === id);

export function useAssistant() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

/** An empty chat and no agent, for erased data and tests. */
export function resetChat() {
  agent?.abort();
  agent = undefined;
  agentKey = "";
  dropFiles();
  state = initial;
  notify();
}

export function setPins(pins: string[]) {
  set({ pins });
}

const readings = new Map<string, AbortController>();
// One after another: reading a scan keeps every core busy.
let reader = Promise.resolve();
const updateFile = (id: string, change: Partial<ChatFile>) =>
  set({
    files: state.files.map((f) => (f.id === id ? { ...f, ...change } : f)),
  });
function dropFiles() {
  for (const control of readings.values()) control.abort();
  readings.clear();
}

/**
 * Reads the text of files on this device for the next message. Returns why
 * some were not taken, in the student's terms.
 */
export function addFiles(files: readonly File[]) {
  const waiting = state.files.filter((f) => !f.sentTo);
  const fresh = files.filter(
    (f) => !waiting.some((w) => w.name === f.name && w.size === f.size),
  );
  const taken = fresh.slice(0, Math.max(0, MAX_FILES - waiting.length));
  const added = taken.map((file) => ({
    file,
    entry: {
      id: `file-${crypto.randomUUID()}`,
      name: file.name || "Pasted file",
      size: file.size,
      status: "reading",
    } satisfies ChatFile,
  }));
  if (added.length)
    set({ files: [...state.files, ...added.map((a) => a.entry)] });
  for (const { file, entry } of added) {
    const control = new AbortController();
    readings.set(entry.id, control);
    reader = reader.then(() => read(file, entry, control.signal));
  }
  return taken.length < fresh.length
    ? `One message can carry ${MAX_FILES} files. The others were not added.`
    : undefined;
}

async function read(file: File, entry: ChatFile, signal: AbortSignal) {
  if (signal.aborted) return;
  try {
    const { extractDocument } = await import("../core/documents");
    const body = await extractDocument(file, {
      signal,
      // A photo among the slides is no reason to refuse the rest.
      gaps: true,
      progress: (progress) => {
        if (!signal.aborted) updateFile(entry.id, { progress });
      },
    });
    signal.throwIfAborted();
    updateFile(entry.id, {
      status: "ready",
      progress: undefined,
      gaps: body.match(/\[No (?:readable text|text recognized) (?:on|in) /g)
        ?.length,
      note: {
        id: entry.id,
        title: entry.name,
        course: ADDED,
        body,
        sourceUrl: "",
        updatedAt: Date.now(),
      },
    });
  } catch (error) {
    if (signal.aborted) return;
    updateFile(entry.id, {
      status: "failed",
      progress: undefined,
      error: fileProblem(error instanceof Error ? error.message : ""),
    });
  } finally {
    readings.delete(entry.id);
  }
}
/** The importer speaks of saving to Library, which this is not. */
function fileProblem(message: string) {
  if (message.startsWith("No readable text"))
    return "No text was found in it. The assistant reads text, not pictures.";
  if (message.startsWith("Unsupported document format"))
    return "This kind of file cannot be read. PDF, Word, PowerPoint, Excel, pictures with text, HTML and text files can.";
  return (
    message
      .replace(/[;.] no partial \w+ was saved\./i, ".")
      .replace("and import it.", "and add it.") ||
    "This file could not be read."
  );
}
/** Shown where a page has its course. */
export const ADDED = "Added to this conversation";

/** Takes a file out of the message box, also while it is being read. */
export function removeFile(id: string) {
  readings.get(id)?.abort();
  set({ files: state.files.filter((f) => f.id !== id || f.sentTo) });
}

/** A different protocol, endpoint or model is a different conversation. */
const keyOf = (p: Provider) => JSON.stringify([p.protocol, p.baseUrl, p.model]);

/** The files this AI has or gets with the next message. */
export const filesFor = (provider: Provider) =>
  state.files.filter(
    (f) => f.note && (!f.sentTo || f.sentTo === keyOf(provider)),
  );

function sessionFor(provider: Provider, model: string) {
  const key = keyOf(provider);
  if (agent && agentKey === key) {
    agent.configure(provider);
    return agent;
  }
  if (agent && state.entries.some((e) => e.kind === "turn"))
    set({
      entries: [
        ...state.entries,
        {
          kind: "divider",
          id: nextId++,
          text:
            `Now using ${model}. Earlier messages stay here but are not sent to it.` +
            (state.files.some((f) => f.sentTo && f.sentTo !== key)
              ? " Nor are the files another AI answered about."
              : "") +
            (state.files.some((f) => f.sentTo === key)
              ? " It can still read the files you sent to it before."
              : ""),
        },
      ],
    });
  agent = new StudyAgent(provider);
  agentKey = key;
  return agent;
}

const flush = (t: Turn): Partial<Turn> =>
  t.draft.trim()
    ? { steps: [...t.steps, { kind: "note", text: t.draft.trim() }], draft: "" }
    : { draft: "" };

/** Why a run ended without an answer, in the student's terms. */
export function describeFailure(error: unknown, minutes: number) {
  if (named(error, "TimeoutError"))
    return `Nothing new arrived for ${minutes} minutes, so Zenrich stopped waiting. Try again or ask a narrower question.`;
  if (error instanceof ProviderError && error.message === "provider_http_error")
    return error.status === 429
      ? "The provider is rate-limiting requests right now (HTTP 429). Wait a moment, then ask again."
      : error.status === 401 || error.status === 403
        ? `The provider refused the request (HTTP ${error.status}). Check the API key in Settings.`
        : `The provider returned HTTP ${error.status}. Try again, or check the model in Settings.`;
  const code = error instanceof Error ? error.message : String(error);
  const known: Record<string, string> = {
    context_limit:
      "This conversation no longer fits the source budget. Choose Compact or New session, then ask again.",
    tool_limit:
      "The assistant kept looking things up without finishing. Ask a narrower question, or name the lecture.",
    initial_context: "Zenrich could not prepare the lecture text. Try again.",
    busy: "Still answering the previous message.",
    empty_message: "Type a message first.",
  };
  if (known[code]) return known[code];
  if (
    /^(incomplete|empty_reply|empty_response|provider_failure|invalid_calls|block_index|response_limit|tool_order)$/.test(
      code,
    )
  )
    return "The answer stopped arriving or could not be read. Try again.";
  return code || "No answer.";
}

function endThinking(t: Turn) {
  return t.thinkingStartedAt !== undefined && t.thinkingEndedAt === undefined
    ? { thinkingEndedAt: Date.now() }
    : {};
}

export type AskOptions = {
  think?: boolean;
  provider: Provider;
  model: string;
  notes: readonly ChatNote[];
  pinned: readonly string[];
  focus?: ChatFocus;
  signal: AbortSignal;
  /** Called on every event, so the time limit counts from the last progress. */
  alive?: () => void;
  /**
   * Gets back what was not answered when it failed or was stopped. `hidden`
   * are corrections that are not on the thread.
   */
  unanswered?: (messages: string[], hidden: string[]) => void;
  limitMinutes: number;
};

/**
 * Asks one question and keeps answering queued follow-ups until the agent
 * is idle. Never throws: failures and Stop are shown on the turn.
 */
export async function ask(message: string, o: AskOptions) {
  const text = message.trim();
  if (!text) return;
  if (state.busy) {
    if (agentKey === keyOf(o.provider)) followUp(text);
    return;
  }
  const session = sessionFor(o.provider, o.model);
  const adding = state.files.filter((f) => !f.sentTo && f.note);
  // Files sent to another AI stay out of this one's reach.
  const earlier = state.files.filter((f) => f.sentTo === agentKey).reverse();
  const notes = [...adding, ...earlier].map((f) => f.note!).concat(o.notes);
  const snapshot: Snapshot = new Map(notes.map((n) => [n.id, n.updatedAt]));
  const first: Turn = {
    kind: "turn",
    id: nextId++,
    question: text,
    files: adding.map(({ id, name, size }) => ({ id, name, size })),
    via: "ask",
    status: "running",
    steps: [],
    draft: "",
    thinking: "",
    step: 0,
    model: o.model,
    snapshot,
  };
  set({
    entries: [...state.entries, first],
    files: state.files.map((f) =>
      adding.includes(f) ? { ...f, sentTo: agentKey } : f,
    ),
    busy: true,
    steering: [],
  });
  let current = first.id;

  const onEvent = (e: AgentEvent) => {
    o.alive?.();
    const t = turn(current);
    if (!t) return;
    switch (e.type) {
      case "turn_start": {
        if (!t.startedAt && t.question === e.message) {
          update(current, () => ({ startedAt: Date.now() }));
          break;
        }
        const queued = state.entries.find(
          (x): x is Turn =>
            x.kind === "turn" &&
            x.status === "queued" &&
            x.question === e.message,
        );
        if (queued) {
          current = queued.id;
          update(current, () => ({ status: "running", startedAt: Date.now() }));
          break;
        }
        // A correction that arrived too late for the previous answer is
        // asked on its own, as the agent does.
        const steering = [...state.steering];
        const at = steering.indexOf(e.message);
        if (at >= 0) steering.splice(at, 1);
        const next: Turn = {
          ...first,
          id: nextId++,
          question: e.message,
          files: [],
          via: "steer",
          steps: [],
          startedAt: Date.now(),
        };
        current = next.id;
        set({ entries: [...state.entries, next], steering });
        break;
      }
      case "text_delta":
      case "thinking_delta": {
        const moved = e.step !== t.step;
        update(
          current,
          (t) => ({
            ...(moved ? flush(t) : {}),
            step: e.step,
            ...(e.type === "text_delta"
              ? { ...endThinking(t), draft: (moved ? "" : t.draft) + e.delta }
              : {
                  thinkingStartedAt: t.thinkingStartedAt ?? Date.now(),
                  thinkingEndedAt: undefined,
                  thinking:
                    t.thinking + (moved && t.thinking ? "\n\n" : "") + e.delta,
                }),
          }),
          true,
        );
        break;
      }
      case "tool_start":
        update(current, (t) => {
          const f = flush(t);
          return {
            ...endThinking(t),
            ...f,
            steps: [
              ...(f.steps ?? t.steps),
              { kind: "tool", call: e.call, automatic: e.automatic },
            ],
          };
        });
        break;
      case "tool_end":
        update(current, (t) => {
          const steps = [...t.steps];
          let at = steps.length - 1;
          for (; at >= 0; at--) {
            const s = steps[at];
            if (
              s.kind === "tool" &&
              s.call.id === e.call.id &&
              s.automatic === e.automatic &&
              !s.result
            )
              break;
          }
          if (at >= 0)
            steps[at] = { ...(steps[at] as ToolStep), result: e.result };
          return { steps };
        });
        break;
      case "steer":
        update(current, (t) => {
          const f = flush(t);
          return {
            ...f,
            steps: [
              ...(f.steps ?? t.steps),
              { kind: "steer", text: e.message },
            ],
          };
        });
        set({ steering: [] });
        break;
      case "turn_end":
        update(current, (t) => ({
          ...endThinking(t),
          status: "done",
          answer: e.answer,
          draft: "",
          endedAt: Date.now(),
        }));
        break;
    }
  };

  try {
    await session.run(
      text,
      {
        notes,
        pinned: o.pinned,
        attached: adding.map((f) => f.id),
        earlier: earlier.map((f) => f.id),
        focus: o.focus,
      },
      { signal: o.signal, onEvent, think: o.think },
    );
  } catch (error) {
    const timedOut = named(error, "TimeoutError");
    const stopped = !timedOut && (isAbort(error) || o.signal.aborted);
    // What streamed so far stays visible as the draft, marked as not kept.
    update(current, (t) => ({
      ...endThinking(t),
      status: stopped ? "stopped" : "failed",
      error: stopped ? undefined : describeFailure(error, o.limitMinutes),
      endedAt: Date.now(),
    }));
    set({
      entries: state.entries.map((e) =>
        e.kind === "turn" && e.status === "queued"
          ? { ...e, status: "dropped" }
          : e,
      ),
    });
    // Not in the conversation, so messages and files go back to the box.
    // Resent as an earlier file, only the start would be read.
    if (agent === session && turn(first.id)) {
      if (turn(first.id)!.status !== "done") {
        const back = new Set(adding.map((f) => f.id));
        // Added again meanwhile: the newer one stays.
        const again = (f: ChatFile) =>
          state.files.some(
            (w) =>
              !w.sentTo &&
              w.status !== "failed" &&
              w.name === f.name &&
              w.size === f.size,
          );
        set({
          files: state.files.flatMap((f) =>
            !back.has(f.id)
              ? [f]
              : again(f)
                ? []
                : [{ ...f, sentTo: undefined }],
          ),
        });
      }
      const lost = state.entries.flatMap((e) =>
        e.kind === "turn" && e.id >= first.id && e.status !== "done"
          ? [
              e.question,
              // Corrections it had already taken were not answered either.
              ...e.steps.flatMap((s) => (s.kind === "steer" ? [s.text] : [])),
            ]
          : [],
      );
      o.unanswered?.(lost, state.steering);
    }
  } finally {
    // Erased meanwhile: this run no longer belongs to the chat on screen.
    if (agent === session)
      set({ busy: false, steering: [], memory: session.messages.length });
  }
}

// By name: an abort reason can come from another realm (a WebView bridge).
function named(error: unknown, name: string) {
  return (
    !!error &&
    typeof error === "object" &&
    "name" in error &&
    error.name === name
  );
}
const isAbort = (error: unknown) => named(error, "AbortError");

/** Correct the running answer at its next step. */
export function steer(text: string) {
  if (!agent?.steer(text)) return false;
  set({ steering: [...state.steering, text.trim()] });
  return true;
}

/** Ask another question once the running answer is done. */
export function followUp(text: string) {
  const running = [...state.entries]
    .reverse()
    .find((e): e is Turn => e.kind === "turn" && e.status === "running");
  if (!running || !agent?.followUp(text)) return false;
  set({
    entries: [
      ...state.entries,
      {
        ...running,
        id: nextId++,
        question: text.trim(),
        files: [],
        via: "follow-up",
        status: "queued",
        steps: [],
        draft: "",
        thinking: "",
        step: 0,
        answer: undefined,
        error: undefined,
        startedAt: undefined,
        endedAt: undefined,
      },
    ],
  });
  return true;
}

export function stop() {
  agent?.abort();
}

/** Keep only a recent part of the conversation in the agent's memory. */
export function compact() {
  if (!agent || agent.busy) return false;
  const before = agent.messages.length;
  agent.compact();
  const after = agent.messages.length;
  if (after === before) return false;
  set({
    memory: after,
    entries: [
      ...state.entries,
      {
        kind: "divider",
        id: nextId++,
        text:
          after === 0
            ? "Compacted. The assistant starts fresh from here; earlier messages stay on screen only."
            : `Compacted. The assistant keeps the last ${after} of ${before} messages; earlier ones stay on screen only.`,
      },
    ],
  });
  return true;
}

/**
 * Clear the thread, its files and the agent's memory. Pins stay, and so do
 * files still waiting in the message box.
 */
export function newSession() {
  if (agent?.busy) return;
  agent?.reset();
  set({
    entries: [],
    files: state.files.filter((f) => !f.sentTo),
    steering: [],
    memory: 0,
  });
}

/** Where a citation or a read range points to, checked against the page now. */
export type Target = {
  noteId: string;
  title: string;
  course: string;
  startLine: number;
  endLine: number;
  /** The cited lines as they were when the answer was written. */
  excerpt: string;
  verified: boolean;
  label: string;
  /** updatedAt when the run read it; undefined if it was not in scope. */
  readAt?: number;
};

export type Located =
  | { state: "missing" }
  | {
      /**
       * current: unchanged since the answer. moved: edited, but the cited text
       * was found again. stale: edited and the text is gone. unverified: the
       * assistant did not read these lines this turn. whole: opened from the
       * start, without cited lines.
       */
      state: "current" | "moved" | "stale" | "unverified" | "whole";
      note: ChatNote;
      lines: string[];
      /** 0 when nothing can be highlighted. */
      startLine: number;
      endLine: number;
    };

export function locate(target: Target, notes: readonly ChatNote[]): Located {
  const note = notes.find((n) => n.id === target.noteId);
  if (!note) return { state: "missing" };
  const lines = linesOf(note.body);
  if (!target.startLine && !target.excerpt)
    return { state: "whole", note, lines, startLine: 0, endLine: 0 };
  const inRange =
    target.startLine >= 1 &&
    target.endLine >= target.startLine &&
    target.endLine <= lines.length;
  const unchanged = target.readAt === note.updatedAt;
  if (unchanged && inRange)
    return {
      state: target.verified ? "current" : "unverified",
      note,
      lines,
      startLine: target.startLine,
      endLine: target.endLine,
    };
  const at = target.excerpt ? note.body.indexOf(target.excerpt) : -1;
  if (at >= 0) {
    const startLine = linesOf(note.body.slice(0, at)).length;
    return {
      state: "moved",
      note,
      lines,
      startLine,
      endLine: startLine + linesOf(target.excerpt).length - 1,
    };
  }
  return { state: "stale", note, lines, startLine: 0, endLine: 0 };
}
