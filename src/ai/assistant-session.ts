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

export type Turn = {
  kind: "turn";
  id: number;
  question: string;
  via: "ask" | "follow-up" | "steer";
  status: "running" | "queued" | "done" | "failed" | "stopped" | "dropped";
  steps: Step[];
  /** The answer as it streams in; replaced by `answer` at the end. */
  draft: string;
  thinking: string;
  step: number;
  /** The draft is complete and is being compared with its cited lines. */
  checking?: boolean;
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
  /** Corrections waiting for the next request boundary. */
  steering: string[];
  busy: boolean;
  /** Messages the agent will send as conversation history. */
  memory: number;
};

const initial: AssistantState = {
  entries: [],
  pins: [],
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

/** For tests: an empty chat and no agent. */
export function resetChat() {
  agent?.abort();
  agent = undefined;
  agentKey = "";
  state = initial;
  notify();
}

export function setPins(pins: string[]) {
  set({ pins });
}

/** A different protocol, endpoint or model is a different conversation. */
const keyOf = (p: Provider) => JSON.stringify([p.protocol, p.baseUrl, p.model]);

function sessionFor(provider: Provider, model: string) {
  const key = keyOf(provider);
  if (agent && agentKey === key) return agent;
  if (agent && state.entries.some((e) => e.kind === "turn"))
    set({
      entries: [
        ...state.entries,
        {
          kind: "divider",
          id: nextId++,
          text: `Now using ${model}. Earlier messages stay here but are not sent to it.`,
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

export type AskOptions = {
  provider: Provider;
  model: string;
  notes: readonly ChatNote[];
  pinned: readonly string[];
  focus?: ChatFocus;
  signal: AbortSignal;
  /** Called on every event, so the time limit counts from the last progress. */
  alive?: () => void;
  limitMinutes: number;
};

/**
 * Asks one question and keeps answering queued follow-ups until the agent
 * is idle. Never throws: failures and Stop are shown on the turn.
 */
export async function ask(message: string, o: AskOptions) {
  const text = message.trim();
  if (!text || state.busy) return;
  const session = sessionFor(o.provider, o.model);
  const snapshot: Snapshot = new Map(o.notes.map((n) => [n.id, n.updatedAt]));
  const first: Turn = {
    kind: "turn",
    id: nextId++,
    question: text,
    via: "ask",
    status: "running",
    steps: [],
    draft: "",
    thinking: "",
    step: 0,
    model: o.model,
    snapshot,
  };
  set({ entries: [...state.entries, first], busy: true, steering: [] });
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
              ? { draft: (moved ? "" : t.draft) + e.delta }
              : {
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
      case "check":
        if (!t.checking) update(current, () => ({ checking: true }));
        break;
      case "turn_end":
        update(current, () => ({
          checking: false,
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
      { notes: o.notes, pinned: o.pinned, focus: o.focus },
      { signal: o.signal, onEvent },
    );
  } catch (error) {
    const timedOut = named(error, "TimeoutError");
    const stopped = !timedOut && (isAbort(error) || o.signal.aborted);
    // What streamed so far stays visible as the draft, marked as not kept.
    update(current, () => ({
      checking: false,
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
  } finally {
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

/** Clear the thread and the agent's memory. Pins stay. */
export function newSession() {
  if (agent?.busy) return;
  agent?.reset();
  set({ entries: [], steering: [], memory: 0 });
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
       * assistant did not read these lines this turn.
       */
      state: "current" | "moved" | "stale" | "unverified";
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
