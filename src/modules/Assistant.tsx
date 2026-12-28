import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  CornerDownRight,
  ListPlus,
  Minimize2,
  Pin,
  RotateCcw,
  Sparkles,
  Square,
} from "lucide-react";
import { useApp } from "../ui/context";
import { PageTitle } from "../ui/shared";
import { db, newNote } from "../core/db";
import { AiDestination, AiResult, useAiRun, type AiAnswer } from "../ui/AiRun";
import { SummaryForm } from "../ui/Summary";
import { FOLLOW_KEY, SEND_KEY, isSendKey } from "../ui/send-key";
import { useChatFocus } from "../ai/useChatFocus";
import { useHeld } from "../ai/runs";
import { agentInstruction, definitions } from "../ai/agent";
import type { Provider } from "../core/schema";
import {
  ask,
  compact,
  followUp,
  newSession,
  setPins,
  steer,
  stop,
  useAssistant,
  type Target,
  type Turn,
} from "../ai/assistant-session";
import { TurnView, savedBody } from "../ui/assistant/Thread";
import { SourceViewer } from "../ui/assistant/SourceViewer";

export { resetChat } from "../ai/assistant-session";

type Mode = "chat" | "summarize";
const modes: { id: Mode; name: string }[] = [
  { id: "chat", name: "Chat" },
  { id: "summarize", name: "Summarize" },
];

// A starter is sent as the student's own message and sets the language of the
// conversation, so it follows the language of their device.
const starters = (focused: boolean) =>
  navigator.language.startsWith("ja")
    ? [
        focused
          ? "この講義の要点を5つ教えて"
          : "いちばん新しい講義の要点を教えて",
        focused
          ? "この講義から一問ずつクイズを出して"
          : "今週の勉強の計画を一緒に考えて",
        "なんだかやる気が出なくて…",
      ]
    : [
        focused
          ? "What are the five main points of this lecture?"
          : "What are the main points of my latest lecture?",
        focused
          ? "Quiz me on this lecture, one question at a time."
          : "Help me plan my studying this week.",
        "I can't get motivated today.",
      ];

export function Assistant() {
  const [mode, setMode] = useHeld<Mode>("assistant-mode", "chat");
  const { go } = useApp();
  return (
    <>
      <PageTitle
        title="AI assistant"
        description="Talk about anything. When it concerns your courses, the assistant opens your lectures itself and cites the exact lines it used."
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

/**
 * What the assistant may read and what it is told, before anything is sent.
 * The model picks lines while answering, so the exact text sent is listed
 * on each answer afterwards.
 */
function AgentPreview({
  provider,
  pages,
  focus,
  pinned,
}: {
  provider: Provider;
  pages: number;
  focus?: string;
  pinned: string[];
}) {
  return (
    <details className="request-preview">
      <summary>Review the instructions, tools and what can be read</summary>
      <div
        className="request-text agent-preview"
        tabIndex={0}
        role="region"
        aria-label="What the assistant is told and may read"
      >
        <p>
          <strong>Can read:</strong> your {pages.toLocaleString()} Library{" "}
          {pages === 1 ? "page" : "pages"} (archived pages excluded)
          {focus ? `, including the open lecture (${focus})` : ""}
          {pinned.length ? ` and ${pinned.length} pinned` : ""}. Read-only: it
          cannot change, save or open anything.
        </p>
        <p>
          <strong>How:</strong> the model decides during the conversation
          whether to look something up, so the exact text it reads is known only
          afterwards. Each answer lists every lookup and the lines returned.
        </p>
        <p>
          <strong>Tools:</strong>
        </p>
        <ul>
          {definitions.map((d) => (
            <li key={d.name}>
              <code>{d.name}</code> {d.description}
            </li>
          ))}
        </ul>
        <p>
          <strong>Instructions:</strong>
        </p>
        <pre>{agentInstruction(provider)}</pre>
      </div>
    </details>
  );
}

function Chat() {
  const { notes, run, notify } = useApp();
  const chat = useAssistant();
  const pinned = chat.pins;
  const focus = useChatFocus();
  const ai = useAiRun("chat");
  const p = ai.provider;
  const [draft, setDraft] = useHeld("chat-draft", "");
  const [choosing, setChoosing] = useState(false);
  const [viewing, setViewing] = useState<Target | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const thread = useRef<HTMLOListElement>(null);
  const busy = chat.busy || ai.busy;
  const usable = useMemo(
    () => notes.filter((n) => n.body.trim() && !n.archivedAt),
    [notes],
  );
  const byId = useMemo(() => new Map(usable.map((n) => [n.id, n])), [usable]);

  // Follow the answer as it streams, unless the student scrolled up to read.
  const pinnedToEnd = useRef(true);
  useEffect(() => {
    const el = thread.current;
    if (el && pinnedToEnd.current) el.scrollTop = el.scrollHeight;
  }, [chat.entries]);

  function send(text = draft) {
    const message = text.trim();
    if (!message) return;
    if (busy) {
      // Enter while answering corrects the running answer (as in Pi).
      if (steer(message)) setDraft("");
      return;
    }
    if (ai.blocked) return;
    setDraft("");
    pinnedToEnd.current = true;
    void ai.start(
      (signal, alive) =>
        ask(message, {
          provider: p,
          model: ai.model,
          notes: usable,
          pinned,
          focus,
          signal,
          alive,
          limitMinutes: ai.limit / 60000,
        }),
      "Ask a narrower question or start a new session.",
      { idle: true },
    );
    input.current?.focus();
  }
  function queue() {
    if (followUp(draft)) setDraft("");
  }

  const save = (t: Turn) =>
    run(
      () =>
        db.notes.add(
          newNote({
            title: t.question.slice(0, 120) || "AI chat",
            body: savedBody(t),
          }),
        ),
      "Saved to Library.",
    );
  const copy = (t: Turn) =>
    run(() => navigator.clipboard.writeText(t.answer!.text), "Copied.");
  const open = (target: Target) => setViewing(target);

  const hint = busy
    ? `${SEND_KEY} steers this answer · ${FOLLOW_KEY} queues a follow-up · Esc stops`
    : `${SEND_KEY} sends · Enter starts a new line`;
  return (
    <section
      className={"panel chat" + (viewing ? " viewing" : "")}
      aria-label="Chat"
    >
      <div className="chat-context">
        <Sparkles size={16} aria-hidden="true" />
        <p className="small">
          {!usable.length
            ? "Your Library has no lectures yet, so answers come from the model alone."
            : focus?.noteIds.length
              ? `Can open ${focus.label} and your other lectures when you ask about them.`
              : focus
                ? `${focus.label} is not in Library yet. Your ${usable.length.toLocaleString()} Library ${usable.length === 1 ? "page is" : "pages are"} opened when you ask about them.`
                : `Your ${usable.length.toLocaleString()} Library ${usable.length === 1 ? "page is" : "pages are"} opened when you ask about them.`}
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
        {chat.memory > 2 && (
          <button
            type="button"
            className="button quiet"
            disabled={busy}
            title="Keep only the recent part of the conversation in the assistant's memory"
            onClick={() => {
              if (!compact()) notify("The conversation is already short.");
            }}
          >
            <Minimize2 size={15} aria-hidden="true" />
            Compact
          </button>
        )}
        {chat.entries.length > 0 && (
          <button
            type="button"
            className="button quiet"
            disabled={busy}
            onClick={() => {
              newSession();
              setViewing(null);
            }}
          >
            <RotateCcw size={15} aria-hidden="true" />
            New session
          </button>
        )}
      </div>
      {choosing && (
        <div className="chat-pins source-list">
          <p className="small muted inset">
            Optional. Pinned pages are read first for every message.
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
      <div className="chat-body">
        <ol
          className="chat-thread"
          ref={thread}
          onScroll={(e) => {
            const el = e.currentTarget;
            pinnedToEnd.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
        >
          {!chat.entries.length && (
            <li className="chat-empty">
              <p>
                Say hello, think something through, or bring up a lecture. It
                remembers this conversation until you start a new session.
              </p>
              <div className="prompt-chips">
                {starters(!!focus?.noteIds.length).map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={busy || !!ai.blocked}
                    onClick={() => send(q)}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </li>
          )}
          {chat.entries.map((e) =>
            e.kind === "divider" ? (
              <li key={e.id} className="chat-divider" role="separator">
                <span>{e.text}</span>
              </li>
            ) : (
              <TurnView
                key={e.id}
                turn={e}
                notes={byId}
                focusLabel={focus?.label}
                clock={e.status === "running" ? ai.clock : undefined}
                onOpen={open}
                onCopy={copy}
                onSave={save}
              />
            ),
          )}
        </ol>
        {viewing && (
          <SourceViewer
            key={`${viewing.noteId}:${viewing.startLine}:${viewing.endLine}:${viewing.label}`}
            target={viewing}
            onClose={() => setViewing(null)}
          />
        )}
      </div>
      {chat.steering.length > 0 && (
        <ul className="chat-queue" aria-label="Waiting to steer the answer">
          {chat.steering.map((s, i) => (
            <li key={i}>
              <CornerDownRight size={14} aria-hidden="true" />
              <span className="muted">Steering at the next step:</span>{" "}
              <span className="queue-text">{s}</span>
            </li>
          ))}
        </ul>
      )}
      <form
        className={"chat-composer" + (busy ? " busy" : "")}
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
          aria-describedby="chat-keys"
          placeholder={
            busy
              ? "Steer this answer, or queue a follow-up…"
              : "Message the assistant…"
          }
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && busy) {
              e.preventDefault();
              stop();
              return;
            }
            const follow =
              busy &&
              e.key === "Enter" &&
              e.altKey &&
              !e.nativeEvent.isComposing;
            if (!follow && !isSendKey(e)) return;
            e.preventDefault();
            if (follow) queue();
            else send();
          }}
        />
        {busy ? (
          <div className="chat-busy-actions">
            <button
              type="submit"
              className="button quiet"
              disabled={!draft.trim()}
              title={`Correct the running answer at its next step (${SEND_KEY})`}
            >
              <CornerDownRight size={15} aria-hidden="true" />
              Steer
            </button>
            <button
              type="button"
              className="button quiet"
              disabled={!draft.trim()}
              title={`Ask this after the current answer (${FOLLOW_KEY})`}
              onClick={queue}
            >
              <ListPlus size={15} aria-hidden="true" />
              Follow up
            </button>
            <button
              type="button"
              className="button primary chat-send stop"
              aria-label="Stop"
              title="Stop (Esc)"
              onClick={stop}
            >
              <Square size={14} fill="currentColor" />
            </button>
          </div>
        ) : (
          <button
            type="submit"
            className="button primary chat-send"
            aria-label={ai.local ? "Ask" : "Send"}
            title={ai.blocked || `Send (${SEND_KEY})`}
            disabled={!draft.trim() || !!ai.blocked}
          >
            <ArrowUp size={18} />
          </button>
        )}
      </form>
      <div className="chat-foot">
        <p id="chat-keys" className="small muted">
          {hint}
        </p>
        {!busy && ai.blocked && (
          <p role="status" className="small">
            {ai.blocked}
          </p>
        )}
        <AiDestination
          ai={ai}
          shares={`your message, recent turns, the name of the open lecture and what the assistant looks up in your ${usable.length.toLocaleString()} Library ${usable.length === 1 ? "page" : "pages"}`}
        />
        <AgentPreview
          provider={p}
          pages={usable.length}
          focus={focus?.label}
          pinned={pinned}
        />
      </div>
    </section>
  );
}

/** Summaries keep explicit source choice: the student decides what to condense. */
function Summaries() {
  const { notes } = useApp();
  const ai = useAiRun("summaries");
  const [chosen, setSelected] = useHeld<string[]>("summaries-sources", []);
  // A page can be deleted between two visits.
  const selected = chosen.filter((id) => notes.some((n) => n.id === id));
  const [answer, setAnswer] = useHeld<AiAnswer | null>("summaries", null);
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
