import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  Brain,
  CornerDownRight,
  FileUp,
  Info,
  Minimize2,
  Pin,
  ScrollText,
  Settings2,
  SlidersHorizontal,
  SquarePen,
  X,
} from "lucide-react";
import { useApp } from "../ui/context";
import { MenuButton } from "../ui/Menu";
import { db, newNote, updateSettings } from "../core/db";
import { AiDestination, AiResult, useAiRun, type AiAnswer } from "../ui/AiRun";
import { SummaryForm } from "../ui/Summary";
import { useChatFocus } from "../ai/useChatFocus";
import { useHeld } from "../ai/runs";
import { agentInstruction, canThink, definitions } from "../ai/agent";
import type { Provider } from "../core/schema";
import {
  addFiles,
  ask,
  compact,
  filesFor,
  followUp,
  newSession,
  setPins,
  steer,
  useAssistant,
  type Target,
  type Turn,
} from "../ai/assistant-session";
import { TurnView, savedBody } from "../ui/assistant/Thread";
import { SourceViewer } from "../ui/assistant/SourceViewer";
import { Composer, useFileDrop } from "../ui/assistant/Composer";

export { resetChat } from "../ai/assistant-session";

type Mode = "chat" | "summarize";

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
  return mode === "chat" ? (
    <Chat onSummarize={() => setMode("summarize")} />
  ) : (
    <Summaries onBack={() => setMode("chat")} />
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
  files,
}: {
  provider: Provider;
  pages: number;
  focus?: string;
  pinned: string[];
  files: number;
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
          {pinned.length ? ` and ${pinned.length} pinned` : ""}
          {files
            ? `, and the ${files === 1 ? "file" : `${files} files`} you added to this conversation`
            : ""}
          . Read-only: it cannot change, save or open anything.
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

/** Pinned pages, or what is sent: opened from the bar, above the box. */
function Panel({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <section
      className="chat-panel"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={`Close ${title}`}
          title="Close (Esc)"
          autoFocus
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </header>
      {children}
    </section>
  );
}

function Chat({ onSummarize }: { onSummarize: () => void }) {
  const { notes, settings, run, notify, go } = useApp();
  const chat = useAssistant();
  const pinned = chat.pins;
  const focus = useChatFocus();
  const ai = useAiRun("chat");
  const p = ai.provider;
  // On unless switched off. Without a switch the service decides by itself.
  const think = settings.assistantThinking !== false;
  const [draft, setDraft] = useHeld("chat-draft", "");
  const [panel, setPanel] = useState<"pins" | "about" | null>(null);
  const [viewing, setViewing] = useState<Target | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const thread = useRef<HTMLOListElement>(null);
  const busy = chat.busy || ai.busy;
  const usable = useMemo(
    () => notes.filter((n) => n.body.trim() && !n.archivedAt),
    [notes],
  );
  const files = useMemo(
    () => chat.files.flatMap((f) => f.note ?? []),
    [chat.files],
  );
  const waiting = chat.files.filter((f) => !f.sentTo);
  const byId = useMemo(
    () => new Map([...files, ...usable].map((n) => [n.id, n])),
    [files, usable],
  );
  const take = (list: readonly File[]) => {
    const notice = addFiles(list);
    if (notice) notify(notice);
    input.current?.focus();
  };
  const { dropping, area } = useFileDrop(take);

  // Follow the answer as it streams, unless the student scrolled up to read.
  // Also when the box below grows and leaves the thread less room.
  const pinnedToEnd = useRef(true);
  const height = useRef(0);
  const toEnd = () => {
    const el = thread.current;
    if (el && pinnedToEnd.current) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(toEnd, [chat.entries]);
  useEffect(() => {
    if (!thread.current || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      height.current = thread.current?.clientHeight ?? 0;
      toEnd();
    });
    watch.observe(thread.current);
    return () => watch.disconnect();
  }, []);

  function send(text = draft) {
    const message = text.trim();
    if (!message) return;
    if (busy) {
      // Sending while it answers corrects the running answer (as in Pi).
      if (steer(message)) setDraft("");
      return;
    }
    if (ai.blocked) return;
    setDraft("");
    setPanel(null);
    pinnedToEnd.current = true;
    void ai.start(
      (signal, alive) =>
        ask(message, {
          provider: p,
          model: ai.model,
          think,
          notes: usable,
          pinned,
          focus,
          signal,
          alive,
          // What is typed stays; the thread still shows the rest.
          unanswered: (messages, hidden) =>
            setDraft((now) =>
              (now.trim() ? [...hidden, now] : [...messages, ...hidden]).join(
                "\n\n",
              ),
            ),
          limitMinutes: ai.limit / 60000,
        }),
      "Ask a narrower question or start a new session.",
      { idle: true },
    );
    input.current?.focus();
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

  const many = `${usable.length.toLocaleString()} Library ${usable.length === 1 ? "page" : "pages"}`;
  const reach = !usable.length
    ? "Your Library has no lectures yet, so answers come from the model alone."
    : focus?.noteIds.length
      ? `Can open ${focus.label} and your other lectures when you ask about them.`
      : focus
        ? `${focus.label} is not in Library yet. Your ${many} can be opened when you ask about them.`
        : `Can open your ${many} when you ask about them.`;
  // Setting up local AI comes before anything can be sent, so it is not hidden.
  const setup = ai.local && !ai.ready;
  return (
    <section
      className={
        "chat" + (viewing ? " viewing" : "") + (dropping ? " dropping" : "")
      }
      aria-label="Chat"
      {...area}
    >
      <h1 className="sr-only">AI assistant</h1>
      <div className="chat-context">
        <p className="small" title={reach}>
          {reach}
        </p>
        {chat.entries.length > 0 && (
          <button
            type="button"
            className="button quiet"
            disabled={busy}
            title="Start over. This conversation and its files are cleared."
            onClick={() => {
              newSession();
              setViewing(null);
            }}
          >
            <SquarePen size={15} aria-hidden="true" />
            New session
          </button>
        )}
        {pinned.length > 0 && (
          <button
            type="button"
            className="button quiet"
            aria-expanded={panel === "pins"}
            title="Pages read first for every message"
            onClick={() => setPanel(panel === "pins" ? null : "pins")}
          >
            <Pin size={15} aria-hidden="true" />
            {pinned.length} pinned
          </button>
        )}
        <MenuButton
          label="Assistant options"
          text="Options"
          icon={<SlidersHorizontal size={15} aria-hidden="true" />}
          items={[
            {
              label: "Pin pages",
              icon: <Pin size={16} />,
              run: () => setPanel("pins"),
            },
            {
              label: "Summarize pages",
              icon: <ScrollText size={16} />,
              run: onSummarize,
            },
            ...(canThink(p)
              ? [
                  {
                    label: think
                      ? "Answer without thinking first"
                      : "Think before answering",
                    icon: <Brain size={16} />,
                    run: () =>
                      void run(
                        () => updateSettings({ assistantThinking: !think }),
                        think
                          ? "From the next message, answers come without thinking first."
                          : "From the next message, the assistant thinks first and you can watch it.",
                      ),
                  },
                ]
              : []),
            ...(chat.memory > 2 && !busy
              ? [
                  {
                    label: "Compact the conversation",
                    icon: <Minimize2 size={16} />,
                    run: () => {
                      if (!compact())
                        notify("The conversation is already short.");
                    },
                  },
                ]
              : []),
            {
              label: "What is sent",
              icon: <Info size={16} />,
              run: () => setPanel("about"),
            },
            {
              label: "Configure AI",
              icon: <Settings2 size={16} />,
              run: () => go("settings"),
            },
          ]}
        />
      </div>
      <div className="chat-body">
        <ol
          className="chat-thread"
          ref={thread}
          onScroll={(e) => {
            const el = e.currentTarget;
            // A change of height scrolls too; only the student leaves the end.
            if (el.clientHeight !== height.current && height.current) return;
            pinnedToEnd.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
        >
          {!chat.entries.length && (
            <li className="chat-empty">
              <p>
                Say hello, think something through, or bring up a lecture. You
                can also add a file and ask about it. The conversation is
                remembered until you start a new session.
              </p>
              {/* A starter would replace the text and take the files along. */}
              {!draft.trim() && !waiting.length && (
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
              )}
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
                queued={e.status === "running" ? ai.queued : ""}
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
            files={files}
            onClose={() => setViewing(null)}
          />
        )}
      </div>
      {panel === "pins" && (
        <Panel title="Pin pages" onClose={() => setPanel(null)}>
          <p className="small muted">
            Optional. The first four pinned pages are read first for every
            message.
          </p>
          <div className="source-list">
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
              <p className="muted">
                Library is empty. Collect a course or import readings to ground
                answers.
              </p>
            )}
          </div>
        </Panel>
      )}
      {panel === "about" && !setup && (
        <Panel title="What is sent" onClose={() => setPanel(null)}>
          <AiDestination
            ai={ai}
            shares={`your message, the text of files you add, recent turns, the name of the open lecture and what the assistant looks up in your ${many}`}
          />
          <p className="footnote">
            Files are read on this computer and only their text is used. They
            stay with this conversation, are not saved to Library, and are gone
            after New session or when Zenrich closes.
          </p>
          <AgentPreview
            provider={p}
            pages={usable.length}
            focus={focus?.label}
            pinned={pinned}
            files={filesFor(p).length}
          />
        </Panel>
      )}
      {setup && (
        <div className="chat-panel">
          <AiDestination ai={ai} shares="" />
        </div>
      )}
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
      <Composer
        draft={draft}
        setDraft={setDraft}
        files={waiting}
        busy={busy}
        blocked={ai.blocked || undefined}
        input={input}
        onSend={() => send()}
        onFollowUp={() => {
          if (followUp(draft)) setDraft("");
        }}
        onNotice={notify}
        destination={
          <button
            type="button"
            className="chat-destination"
            aria-expanded={panel === "about"}
            title="What is sent, and where"
            onClick={() => setPanel(panel === "about" ? null : "about")}
          >
            <span className="status-dot" aria-hidden="true" />
            <span>
              {ai.local ? "Stays on this computer" : `Sent to ${ai.host}`}
              <span className="muted"> · {ai.model}</span>
            </span>
          </button>
        }
      />
      {dropping && (
        <div className="chat-drop" aria-hidden="true">
          <FileUp size={22} />
          Drop files to add them to your message
        </div>
      )}
    </section>
  );
}

/** Summaries keep explicit source choice: the student decides what to condense. */
function Summaries({ onBack }: { onBack: () => void }) {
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
      <div className="page-heading">
        <div>
          <button type="button" className="button quiet back" onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" />
            Back to the conversation
          </button>
          <h1>Summarize pages</h1>
        </div>
      </div>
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
