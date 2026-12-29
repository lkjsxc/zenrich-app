// Shared pieces of an explicit AI request: where it goes, the complete
// request, Cancel with a visible timer, and the answer with Copy and Save.
// The Assistant (questions and summaries) and the Library editor's
// summary use the same flow.
import { useEffect, useReducer, useRef, type ReactNode } from "react";
import { Copy, NotebookPen, Square } from "lucide-react";
import { useApp } from "./context";
import { endpoint, systemPrompt } from "../ai/providers";
import { db, newNote } from "../core/db";
import type { Provider } from "../core/schema";
import { isLocalProvider } from "../ai/local";
import { localAiReady, useLocalAi } from "../ai/useLocalAi";
import { beginRun, endRun, useRun } from "../ai/runs";
import { enqueueJob, useJobs } from "../ai/queue";
import { queueLine } from "./queue-line";
import { LocalAiPanel } from "./AiSetup";
import { useLocalModel } from "./local-names";

// An online provider answers in seconds; the local model can need minutes on
// a CPU, so it gets a longer limit with a visible timer and Cancel.
const LIMIT = { online: 120_000, local: 600_000 };

export type AiRun = ReturnType<typeof useAiRun>;

/**
 * A request on the provider chosen in Settings, or on `chosen`. It runs under
 * `key`, not in the view: leaving the view does not stop it, and the view
 * shows it again on return. `work` must put its answer somewhere that
 * outlives the view too (useHeld, or a store).
 */
export function useAiRun(key: string, chosen?: Provider) {
  const { settings, run } = useApp();
  const provider = chosen ?? settings.provider;
  const local = isLocalProvider(provider);
  // Always called: Make cards can switch between online and local.
  const localAi = useLocalAi(local);
  const ready = !local || localAiReady(localAi);
  const current = useRun(key);
  const busy = !!current;
  const jobs = useJobs();
  const job = jobs.find((j) => j.key === key);
  const queued = current ? queueLine(job, jobs) : "";
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!current) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [current]);
  let host = "Not configured";
  try {
    host = new URL(provider.baseUrl).host;
  } catch {}
  const localName = useLocalModel().name;
  const model = local ? localName : provider.model;
  // Why a request cannot be sent yet, before any input checks.
  const blocked = !ready
    ? "Set up AI on this computer first, or choose an online service in Settings."
    : !provider.model.trim()
      ? "Choose a model in Settings first."
      : "";

  /**
   * Runs `work` with Cancel and the time limit. With `idle`, the limit counts
   * from the last `alive()` call instead of the start, so a streaming answer
   * that keeps arriving (several tool rounds, queued follow-ups) is not cut
   * off while a stalled one still is.
   *
   * Waiting for another request does not count towards the limit. A summary
   * or cards take their place in the queue here. The chat takes its own, so
   * the question is in the thread while it waits: its limit starts with the
   * first `alive()`, when its turn comes.
   */
  async function start(
    work: (signal: AbortSignal, alive: () => void) => Promise<void>,
    tooSlow: string,
    { idle = false }: { idle?: boolean } = {},
  ) {
    if (blocked) return;
    const mine = beginRun(key, local);
    if (!mine) return;
    const c = mine.control;
    const limit = local ? LIMIT.local : LIMIT.online;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        c.abort(new DOMException("No progress", "TimeoutError"));
      }, limit);
    };
    const alive = () => {
      if (idle && !c.signal.aborted) arm();
    };
    try {
      await run(async () => {
        if (!local) endpoint(provider.baseUrl);
        try {
          if (idle) await work(c.signal, alive);
          else
            await enqueueJob(
              {
                key,
                lane: local ? "local" : "online",
                kind: key === "cards" ? "cards" : "summary",
              },
              c.signal,
              async (signal) => {
                arm();
                await work(signal, alive);
              },
            );
        } catch (e) {
          if (timedOut)
            throw new Error(
              `${idle ? "Nothing new arrived for" : "No answer after"} ${limit / 60000} minutes. ${tooSlow}`,
            );
          if (c.signal.aborted) throw new Error("Stopped. Nothing was saved.");
          throw e;
        }
      });
    } finally {
      clearTimeout(timer);
      endRun(key, mine);
    }
  }

  const elapsed = current
    ? Math.max(
        0,
        Math.floor((Date.now() - (job?.startedAt ?? current.startedAt)) / 1000),
      )
    : 0;
  const clock = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
  return {
    provider,
    local,
    ready,
    host,
    model,
    blocked,
    busy,
    /** Where the running request went, else where the next one goes. */
    runsLocal: current?.local ?? local,
    clock,
    /** "Queued, 1 ahead: …" while other requests go first, else empty. */
    queued,
    limit: local ? LIMIT.local : LIMIT.online,
    start,
    cancel: () => current?.control.abort(),
  };
}

/** The complete request, both messages, behind a disclosure. */
export function RequestPreview({
  provider,
  prompt,
  instruction,
}: {
  provider: Provider;
  prompt: string;
  /** Replaces the study system prompt, as generate() does. */
  instruction?: string;
}) {
  const system = instruction ?? systemPrompt(provider);
  return (
    <details className="request-preview">
      <summary>
        Review the instructions and sources (
        {(prompt.length + system.length).toLocaleString()} characters)
      </summary>
      <pre
        className="request-text"
        tabIndex={0}
        role="region"
        aria-label="Complete AI request"
      >
        {system + "\n\n" + prompt}
      </pre>
    </details>
  );
}

/** Where the request goes, or the local setup when it is not ready yet. */
export function AiDestination({ ai, shares }: { ai: AiRun; shares: string }) {
  const p = ai.provider;
  if (ai.local && !ai.ready)
    return (
      <div className="assistant-setup">
        <LocalAiPanel compact />
      </div>
    );
  return (
    <>
      <div className="request-destination">
        <span className="status-dot" />
        <span>
          {ai.local ? ai.model : p.model || "Choose a model in Settings"}
          <small>
            {ai.local
              ? "On this computer"
              : `${ai.host} · up to ${p.maxTokens} output tokens`}
          </small>
        </span>
      </div>
      <p className="footnote">
        {ai.local
          ? "Runs on this computer: nothing leaves it. Long answers can take a few minutes."
          : `Sending shares ${shares} with the provider above. Its API charges and data policy apply. No automatic retries or background calls.`}
      </p>
    </>
  );
}

/** The send button, then Cancel with the elapsed time while it runs. */
export function AiActions({
  ai,
  label,
  icon,
  disabled,
  hint,
  onSend,
}: {
  ai: AiRun;
  label: string;
  icon: ReactNode;
  disabled: boolean;
  hint: string;
  onSend: () => void;
}) {
  return (
    <div className="button-row">
      <button
        className="button primary"
        disabled={ai.busy || !!ai.blocked || disabled}
        onClick={onSend}
      >
        {icon}
        {ai.queued ? "Queued" : ai.busy ? "Thinking…" : label}
      </button>
      {ai.busy ? (
        <>
          <button className="button secondary" onClick={ai.cancel}>
            <Square size={14} />
            Cancel
          </button>
          {ai.queued ? (
            <span className="muted small" role="status">
              {ai.queued}
            </span>
          ) : (
            <span className="muted small" role="timer" aria-live="off">
              {ai.runsLocal
                ? "Thinking on this computer"
                : "Waiting for the answer"}{" "}
              · {ai.clock}
            </span>
          )}
        </>
      ) : (
        <span className="muted small" role="status">
          {ai.blocked || hint}
        </span>
      )}
    </div>
  );
}

export type AiAnswer = {
  heading: string;
  text: string;
  /** "[S1] Title" for each source sent. */
  sources: { id: string; title: string }[];
  model: string;
  save: { title: string; course?: string };
};

/**
 * The answer with its sources, Copy and Save as a page. A panel puts the
 * actions beside the heading; inline (inside another panel) puts them under
 * the text, so a narrow tile keeps them on one line.
 */
export function AiResult({
  answer,
  inline = false,
  extra,
}: {
  answer: AiAnswer;
  inline?: boolean;
  extra?: ReactNode;
}) {
  const { run } = useApp();
  // A new answer can land below the fold (the Assistant's grid is tall).
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [answer]);
  const actions = (
    <div className="button-row">
      <button
        className="button quiet"
        onClick={() =>
          run(() => navigator.clipboard.writeText(answer.text), "Copied.")
        }
      >
        <Copy size={16} />
        Copy
      </button>
      <button
        className="button secondary"
        onClick={() =>
          run(
            () =>
              db.notes.add(
                newNote({
                  title: answer.save.title.slice(0, 120),
                  course: answer.save.course ?? "",
                  body: `${answer.text}\n\nSources:\n${answer.sources.map((s) => s.title).join("\n")}\n\nGenerated with ${answer.model}. Verify against the originals.`,
                }),
              ),
            "Saved to Library.",
          )
        }
      >
        <NotebookPen size={16} />
        Save as a page
      </button>
      {extra}
    </div>
  );
  return (
    <section
      ref={ref}
      className={inline ? "answer-inline" : "panel answer-panel"}
      aria-label={answer.heading}
    >
      <div className="panel-heading">
        <h2>{answer.heading}</h2>
        {!inline && actions}
      </div>
      <div className="answer-text">{answer.text}</div>
      <div className="answer-sources">
        {answer.sources.map((s) => (
          <span key={s.id}>{s.title}</span>
        ))}
      </div>
      {inline && actions}
      <p className="footnote">
        AI can make mistakes. Citations are suggestions to check against your
        original material.
      </p>
    </section>
  );
}
