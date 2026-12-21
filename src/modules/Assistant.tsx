import { useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  Copy,
  NotebookPen,
  Pin,
  RotateCcw,
  Sparkles,
  Square,
} from "lucide-react";
import { useApp } from "../ui/context";
import { PageTitle } from "../ui/shared";
import { generate, systemPrompt } from "../ai/providers";
import { db, newNote } from "../core/db";
import {
  AiDestination,
  AiResult,
  RequestPreview,
  useAiRun,
  type AiAnswer,
} from "../ui/AiRun";
import { SummaryForm } from "../ui/Summary";
import {
  CHAT_INSTRUCTION,
  chatContext,
  type ChatSource,
  type ChatTurn,
} from "../ai/chat";
import { useChatFocus } from "../ai/useChatFocus";
import { isDesktop } from "../core/desktop-browser";

type Mode = "chat" | "summarize";
const modes: { id: Mode; name: string }[] = [
  { id: "chat", name: "Chat" },
  { id: "summarize", name: "Summarize" },
];

type Message = ChatTurn & {
  sources?: ChatSource[];
  steps?: string[];
  model?: string;
  failed?: boolean;
};

// The conversation lives as long as the workspace window, across screens,
// and is never written to storage: it can quote private course material.
let thread: Message[] = [];
let pins: string[] = [];
const listeners = new Set<() => void>();
const setThread = (next: Message[]) => {
  thread = next;
  listeners.forEach((l) => l());
};
const setPins = (next: string[]) => {
  pins = next;
  listeners.forEach((l) => l());
};
function useChat() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => thread,
  );
}
function usePins() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pins,
  );
}
/** For tests: start with an empty chat. */
export function resetChat() {
  thread = [];
  pins = [];
  listeners.forEach((l) => l());
}

const starters = (focused: boolean) =>
  focused
    ? [
        "Summarize this lecture in five points.",
        "Quiz me on this lecture with three questions.",
        "What should I remember for the report?",
      ]
    : [
        "Explain the key ideas of my latest lecture.",
        "Help me test my understanding.",
        "Help me outline a report.",
      ];

export function Assistant() {
  const [mode, setMode] = useState<Mode>("chat");
  const { go } = useApp();
  return (
    <>
      <PageTitle
        title="AI assistant"
        description="Chat about your courses. Zenrich finds the lecture text for each message, so there is nothing to pick first."
        action={
          <button className="button secondary" onClick={() => go("settings")}>
            Configure AI
            <ArrowUpRight size={16} />
          </button>
        }
      />
      <div
        className="segmented assistant-mode"
        role="radiogroup"
        aria-label="What to do"
      >
        {modes.map((m) => (
          <button
            type="button"
            key={m.id}
            role="radio"
            aria-checked={mode === m.id}
            className={mode === m.id ? "selected" : ""}
            onClick={() => setMode(m.id)}
          >
            {m.name}
          </button>
        ))}
      </div>
      {mode === "chat" ? <Chat /> : <Summaries />}
    </>
  );
}

function Chat() {
  const { notes, run, openInLibrary } = useApp();
  const messages = useChat();
  const pinned = usePins();
  const focus = useChatFocus();
  const ai = useAiRun();
  const p = ai.provider;
  const [draft, setDraft] = useState("");
  const [choosing, setChoosing] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const instruction = `${systemPrompt(p)}\n${CHAT_INSTRUCTION}`;
  const history: ChatTurn[] = messages
    .filter((m) => !m.failed)
    .map(({ role, text }) => ({ role, text }));
  const next = chatContext({
    message: draft || "…",
    history,
    notes,
    pinned,
    focus,
    budget: p.contextChars,
  });

  function send(text = draft) {
    const message = text.trim();
    if (!message || ai.busy || ai.blocked) return;
    const context = chatContext({
      message,
      history,
      notes,
      pinned,
      focus,
      budget: p.contextChars,
    });
    if (context.error) return;
    setDraft("");
    const asked = [...thread, { role: "user" as const, text: message }];
    setThread(asked);
    void ai.start(async (signal) => {
      try {
        const reply = await generate(p, context.prompt, signal, instruction);
        setThread([
          ...asked,
          {
            role: "assistant",
            text: reply,
            sources: context.sources,
            steps: context.steps,
            model: ai.model,
          },
        ]);
      } catch (e) {
        setThread([
          ...asked,
          {
            role: "assistant",
            text: e instanceof Error ? e.message : "No answer.",
            failed: true,
          },
        ]);
        throw e;
      }
    }, "Ask a shorter question or start a new chat.");
    input.current?.focus();
  }

  const save = (m: Message, question: string) =>
    run(
      () =>
        db.notes.add(
          newNote({
            title: question.slice(0, 120) || "AI chat",
            body: `${m.text}\n\nSources:\n${(m.sources ?? []).map((s) => `[${s.label}] ${s.title}`).join("\n")}\n\nGenerated with ${m.model}. Verify against the originals.`,
          }),
        ),
      "Saved to Library.",
    );
  const usable = notes.filter((n) => n.body.trim() && !n.archivedAt);

  return (
    <section className="panel chat" aria-label="Chat">
      <div className="chat-context">
        <Sparkles size={16} aria-hidden="true" />
        <p className="small">
          <strong>Context: automatic.</strong>{" "}
          {focus
            ? `Uses the open page (${focus.label}) and matching Library pages.`
            : isDesktop()
              ? "Uses matching Library pages. Open a lecture on ZEN Study to focus on it."
              : "Uses matching Library pages."}
          {pinned.length > 0 && ` ${pinned.length} pinned.`}
        </p>
        <button
          type="button"
          className="button quiet"
          aria-expanded={choosing}
          onClick={() => setChoosing(!choosing)}
        >
          <Pin size={15} aria-hidden="true" />
          {choosing ? "Done" : "Pin pages"}
        </button>
        {messages.length > 0 && (
          <button
            type="button"
            className="button quiet"
            disabled={ai.busy}
            onClick={() => setThread([])}
          >
            <RotateCcw size={15} aria-hidden="true" />
            New chat
          </button>
        )}
      </div>
      {choosing && (
        <div className="chat-pins source-list">
          <p className="small muted inset">
            Optional. Pinned pages are always sent, whole when they fit.
          </p>
          {usable.map((n) => (
            <label key={n.id} className="source-row">
              <input
                type="checkbox"
                checked={pinned.includes(n.id)}
                disabled={!pinned.includes(n.id) && pinned.length >= 6}
                onChange={(e) =>
                  setPins(
                    e.target.checked
                      ? [...pinned, n.id]
                      : pinned.filter((id) => id !== n.id),
                  )
                }
              />
              <span>
                <strong>{n.title}</strong>
                <small>{n.course || n.kind}</small>
              </span>
            </label>
          ))}
          {!usable.length && (
            <p className="inset muted">
              Library is empty. Collect a course or import readings to ground
              answers.
            </p>
          )}
        </div>
      )}
      <ol className="chat-thread" aria-live="polite">
        {!messages.length && (
          <li className="chat-empty">
            <p>
              Ask anything about your lectures. Each answer shows what Zenrich
              read for it.
            </p>
            <div className="prompt-chips">
              {starters(!!focus?.noteIds.length).map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={ai.busy || !!ai.blocked}
                  onClick={() => send(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </li>
        )}
        {messages.map((m, i) => (
          <li
            key={i}
            className={`chat-message ${m.role}${m.failed ? " failed" : ""}`}
            aria-label={m.role === "user" ? "You" : "Assistant"}
          >
            <div className="chat-bubble">{m.text}</div>
            {m.role === "assistant" && !m.failed && (
              <div className="chat-meta">
                {!!m.steps?.length && (
                  <details className="chat-steps">
                    <summary>
                      How Zenrich answered · {m.sources?.length ?? 0}{" "}
                      {m.sources?.length === 1 ? "source" : "sources"}
                    </summary>
                    <ul>
                      {m.steps.map((s) => (
                        <li key={s}>{s}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {!!m.sources?.length && (
                  <div className="answer-sources">
                    {m.sources.map((s) => (
                      <button
                        type="button"
                        key={s.id}
                        title={`${s.whole ? "Read in full" : "Matching passages"} · ${s.why}`}
                        onClick={() => openInLibrary(s.id)}
                      >
                        [{s.label}] {s.title}
                      </button>
                    ))}
                  </div>
                )}
                <div className="chat-actions">
                  <button
                    type="button"
                    className="button quiet"
                    onClick={() =>
                      run(
                        () => navigator.clipboard.writeText(m.text),
                        "Copied.",
                      )
                    }
                  >
                    <Copy size={15} />
                    Copy
                  </button>
                  <button
                    type="button"
                    className="button quiet"
                    onClick={() => save(m, messages[i - 1]?.text ?? "")}
                  >
                    <NotebookPen size={15} />
                    Save as a page
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
        {ai.busy && (
          <li className="chat-message assistant pending" aria-label="Assistant">
            <div className="chat-bubble">
              <span className="chat-typing" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="small muted" role="timer" aria-live="off">
                {ai.local
                  ? "Thinking on this computer"
                  : "Waiting for the answer"}{" "}
                · {ai.clock}
              </span>
              <button
                type="button"
                className="button quiet"
                onClick={ai.cancel}
              >
                <Square size={14} />
                Cancel
              </button>
            </div>
          </li>
        )}
      </ol>
      <form
        className="chat-composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          ref={input}
          rows={2}
          value={draft}
          maxLength={8000}
          aria-label="Message"
          placeholder={
            focus ? `Ask about ${focus.label}…` : "Ask about your courses…"
          }
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button
          type="submit"
          className="button primary chat-send"
          aria-label={ai.local ? "Ask" : "Send"}
          title={ai.blocked || "Send (Enter)"}
          disabled={!draft.trim() || ai.busy || !!ai.blocked || !!next.error}
        >
          <ArrowUp size={18} />
        </button>
      </form>
      <div className="chat-foot">
        {(ai.blocked || next.error) && (
          <p role="status" className="small">
            {ai.blocked || next.error}
          </p>
        )}
        <AiDestination
          ai={ai}
          shares="your message, recent turns and the lecture text Zenrich picks"
        />
        <RequestPreview
          provider={p}
          prompt={next.prompt}
          instruction={instruction}
        />
      </div>
    </section>
  );
}

/** Summaries keep explicit source choice: the student decides what to condense. */
function Summaries() {
  const { notes } = useApp();
  const ai = useAiRun();
  const [selected, setSelected] = useState<string[]>([]);
  const [answer, setAnswer] = useState<AiAnswer | null>(null);
  const sources = notes.filter((n) => selected.includes(n.id));
  const courses = new Set(sources.map((s) => s.course));
  return (
    <>
      <div className="assistant-grid">
        <section className="panel question-panel">
          <p className="muted small summary-intro">
            The main points of the selected sources, each one cited with [S1],
            [S2] so you can check it against the original.
          </p>
          <SummaryForm
            ai={ai}
            sources={sources}
            course={courses.size === 1 ? [...courses][0] : undefined}
            empty="Pick at least one source to summarize."
            onAnswer={setAnswer}
          />
        </section>
        <section className="panel sources-panel">
          <div className="panel-heading">
            <div>
              <h2>Your sources</h2>
            </div>
            <span className="pill">{selected.length}/6</span>
          </div>
          <p className="muted small inset">
            Selected materials are sent in full. If they exceed your source
            budget, choose fewer materials
            {ai.local
              ? "."
              : " or increase it in Settings → AI and transcription → Advanced."}
          </p>
          <div className="source-list">
            {notes
              .filter((n) => n.body.trim())
              .map((n) => (
                <label key={n.id} className="source-row">
                  <input
                    type="checkbox"
                    checked={selected.includes(n.id)}
                    disabled={!selected.includes(n.id) && selected.length >= 6}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...selected, n.id]
                          : selected.filter((id) => id !== n.id),
                      )
                    }
                  />
                  <span>
                    <strong>{n.title}</strong>
                    <small>{n.course || n.kind}</small>
                  </span>
                </label>
              ))}
          </div>
        </section>
      </div>
      {answer && <AiResult answer={answer} />}
    </>
  );
}
