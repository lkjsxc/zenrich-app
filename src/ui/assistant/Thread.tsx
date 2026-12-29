// One question and its live answer: lookups as they happen, quiet thinking,
// the streamed text, then the final answer with checked line citations.
import { Message } from "../shared";
import { memo, useLayoutEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Copy,
  CornerDownRight,
  FileSearch,
  FileText,
  Hourglass,
  List,
  LoaderCircle,
  NotebookPen,
  ScanText,
} from "lucide-react";
import type { Step, Target, ToolStep, Turn } from "../../ai/assistant-session";
import type { ChatNote } from "../../ai/chat";
import type { Citation } from "../../ai/citations";
import {
  describe,
  lineLabel,
  partlyRead,
  summarize,
  type Range,
} from "./activity";
import { fileSize } from "./Composer";
import { Rich, citeLabel, citeState } from "./Rich";

export type Open = (target: Target) => void;

const icons = {
  list_materials: List,
  search_materials: FileSearch,
  read_material: BookOpen,
  get_open_page: ScanText,
};

export function citationTarget(c: Citation, turn: Turn): Target {
  return {
    noteId: c.noteId,
    title: c.title,
    course: c.course,
    startLine: c.startLine,
    endLine: c.endLine,
    excerpt: c.excerpt,
    verified: c.verified,
    label: c.ref,
    readAt: turn.snapshot.get(c.noteId),
  };
}

/** An added file from its first line, as it was read on this computer. */
function fileTarget(file: Turn["files"][number], turn: Turn): Target {
  return {
    noteId: file.id,
    title: file.name,
    course: "",
    startLine: 0,
    endLine: 0,
    excerpt: "",
    verified: true,
    label: "Text of the file",
    readAt: turn.snapshot.get(file.id),
  };
}

const clockTime = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function rangeTarget(
  r: Range,
  turn: Turn,
  notes: ReadonlyMap<string, ChatNote>,
): Target {
  const note = notes.get(r.noteId);
  return {
    ...r,
    title: note?.title ?? "Page",
    course: note?.course ?? "",
    excerpt: "",
    verified: true,
    label: "Read for this answer",
    readAt: turn.snapshot.get(r.noteId),
  };
}

function ToolLine({
  step,
  turn,
  notes,
  focusLabel,
  onOpen,
}: {
  step: ToolStep;
  turn: Turn;
  notes: ReadonlyMap<string, ChatNote>;
  focusLabel?: string;
  onOpen: Open;
}) {
  const line = describe(step, notes, focusLabel);
  const Icon = icons[step.call.name as keyof typeof icons] ?? FileSearch;
  const running = !step.result && turn.status === "running";
  const args = Object.entries(
    (step.call.args ?? {}) as Record<string, unknown>,
  ).map(([k, v]) => [
    k === "noteId" ? "page" : k,
    k === "noteId" ? (notes.get(String(v))?.title ?? String(v)) : String(v),
  ]);
  return (
    <li
      className={
        "act-line" +
        (running ? " running" : "") +
        (line.failed ? " failed" : "") +
        (!step.result && !running ? " cut" : "")
      }
    >
      <details>
        <summary>
          <span className="act-icon" aria-hidden="true">
            {running ? (
              <LoaderCircle size={14} className="spin" />
            ) : (
              <Icon size={14} />
            )}
          </span>
          <span className="act-text">{line.text}</span>
          {step.automatic && (
            <span
              className="act-tag"
              title="Zenrich reads this before the model starts"
            >
              auto
            </span>
          )}
          <ChevronRight size={13} className="act-chevron" aria-hidden="true" />
        </summary>
        <div className="act-detail">
          {args.length > 0 && (
            <dl>
              {args.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {step.result && (
            <pre tabIndex={0} aria-label="What the tool returned">
              {step.result.text || "(nothing)"}
              {step.result.truncated ? "\n[truncated]" : ""}
            </pre>
          )}
          {!step.result && !running && (
            <p className="small muted">Interrupted before it finished.</p>
          )}
        </div>
      </details>
      {line.ranges.length > 0 && (
        <span className="act-ranges">
          {line.ranges.slice(0, 6).map((r) => (
            <button
              key={`${r.noteId}:${r.startLine}`}
              type="button"
              className="range-chip"
              title={`Show ${notes.get(r.noteId)?.title ?? "page"} ${lineLabel(r.startLine, r.endLine)}`}
              onClick={() => onOpen(rangeTarget(r, turn, notes))}
            >
              {line.ranges.some((x) => x.noteId !== r.noteId) && (
                <span className="range-title">
                  {notes.get(r.noteId)?.title ?? "page"}
                </span>
              )}
              {lineLabel(r.startLine, r.endLine)}
            </button>
          ))}
          {line.ranges.length > 6 && (
            <span className="small muted">+{line.ranges.length - 6}</span>
          )}
        </span>
      )}
    </li>
  );
}

function StepView(props: {
  step: Step;
  turn: Turn;
  notes: ReadonlyMap<string, ChatNote>;
  focusLabel?: string;
  onOpen: Open;
}) {
  const { step } = props;
  if (step.kind === "tool") return <ToolLine {...props} step={step} />;
  if (step.kind === "steer")
    return (
      <li className="steer-line">
        <CornerDownRight size={14} aria-hidden="true" />
        <span>
          <span className="muted">You steered:</span> {step.text}
        </span>
      </li>
    );
  return (
    <li className="note-line">
      <Rich text={step.text} provisional />
    </li>
  );
}

/** What the assistant is doing right now, for the live status line. */
function doing(turn: Turn, notes: ReadonlyMap<string, ChatNote>) {
  const last = turn.steps.at(-1);
  if (last?.kind === "tool" && !last.result)
    return describe(last, notes).text + "…";
  if (turn.draft) return "Writing…";
  if (turn.thinking) return "Thinking…";
  if (last?.kind === "steer") return "Taking your correction into account…";
  return turn.steps.length ? "Deciding what to read next…" : "Thinking…";
}

/** Whole seconds from the first thought to the first word of the answer. */
function thoughtSeconds(
  turn: Turn & { thinkingStartedAt?: number; thinkingEndedAt?: number },
) {
  if (!turn.thinkingStartedAt || !turn.thinkingEndedAt) return;
  return Math.max(
    1,
    Math.round((turn.thinkingEndedAt - turn.thinkingStartedAt) / 1000),
  );
}

/** The sentence being thought, for the folded line. */
function latestThought(text: string) {
  const line = text.trimEnd().split("\n").at(-1) ?? "";
  return line
    .slice(-400)
    .split(/(?<=[。．！？!?]|\.\s)/)
    .at(-1)!
    .replace(/[*_`#>]/g, "")
    .trim()
    .slice(-160);
}

/**
 * The model's thinking. Folded, it is one line: the sentence being thought
 * while it runs, how long it took afterwards. Opened, it follows the newest
 * text until the student scrolls back.
 */
function Thinking({
  text,
  live,
  seconds,
}: {
  text: string;
  /** Still thinking: no answer text yet and no lookup under way. */
  live: boolean;
  seconds?: number;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && open && live && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [text, open, live]);
  return (
    <details
      className={"chat-thinking" + (live ? " live" : "")}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <ChevronRight size={13} aria-hidden="true" />
        <span className="thinking-title">
          {live
            ? "Thinking"
            : seconds
              ? `Thought for ${seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`}`
              : "Thoughts"}
        </span>
        {live && !open && (
          <span className="thinking-now" aria-hidden="true">
            {latestThought(text)}
          </span>
        )}
      </summary>
      <div
        ref={box}
        className="thinking-text"
        tabIndex={0}
        role="region"
        aria-label="The model's thinking"
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
        }}
      >
        {text}
      </div>
    </details>
  );
}

function Sources({
  turn,
  citations,
  onOpen,
}: {
  turn: Turn;
  citations: readonly Citation[];
  onOpen: Open;
}) {
  if (!citations.length) return null;
  const checked = citations.filter((c) => c.verified).length;
  return (
    <div className="cite-list">
      <p className="small muted">
        {checked === citations.length
          ? `${checked} ${checked === 1 ? "citation" : "citations"}, each checked against the lines read`
          : `${checked} of ${citations.length} citations checked against the lines read`}
      </p>
      <ul>
        {citations.map((c, i) => {
          const state = citeState(c);
          const Mark =
            state === "verified"
              ? CheckCircle2
              : state === "unknown"
                ? AlertTriangle
                : CircleDashed;
          return (
            <li key={i}>
              <button
                type="button"
                className={`cite-row ${state}`}
                disabled={state === "unknown"}
                onClick={() => onOpen(citationTarget(c, turn))}
                title={
                  state === "verified"
                    ? "Open these lines"
                    : state === "unknown"
                      ? "This reference does not match any page in scope"
                      : "The assistant did not read these lines in this conversation"
                }
              >
                <Mark size={14} aria-hidden="true" />
                <span className="cite-ref">{c.ref.slice(0, 24)}</span>
                <span className="cite-title">
                  {state === "unknown" ? "Unknown source" : c.title}
                </span>
                {c.startLine > 0 && (
                  <span className="cite-lines">{citeLabel(c)}</span>
                )}
                {state === "unverified" && (
                  <span className="cite-flag">not checked</span>
                )}
                {c.excerpt && (
                  <span className="cite-excerpt">
                    {c.excerpt.replace(/\s+/g, " ").slice(0, 160)}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export const TurnView = memo(function TurnView({
  turn,
  notes,
  focusLabel,
  clock,
  queued = "",
  onOpen,
  onCopy,
  onSave,
}: {
  turn: Turn;
  notes: ReadonlyMap<string, ChatNote>;
  focusLabel?: string;
  /** Elapsed time, only for the running turn. */
  clock?: string;
  /** Its place in the queue while other requests go first. */
  queued?: string;
  onOpen: Open;
  onCopy: (turn: Turn) => void;
  onSave: (turn: Turn) => void;
}) {
  const running = turn.status === "running";
  const [showSteps, setShowSteps] = useState(false);
  const tools = turn.steps.filter((s): s is ToolStep => s.kind === "tool");
  const label =
    turn.status === "queued"
      ? "Queued follow-up"
      : turn.status === "dropped"
        ? "Not asked: the conversation stopped first"
        : turn.via === "follow-up"
          ? "Follow-up"
          : turn.via === "steer"
            ? "Correction, asked after the answer finished"
            : "";
  const text = turn.answer?.text ?? turn.draft;
  const last = turn.steps.at(-1);
  const looking = last?.kind === "tool" && !last.result;
  return (
    <>
      <li
        className={`chat-message user${turn.status === "queued" || turn.status === "dropped" ? " waiting" : ""}`}
        aria-label="You"
      >
        {label && <span className="chat-label">{label}</span>}
        {turn.files.length > 0 && (
          <ul className="sent-files" aria-label="Added files">
            {turn.files.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  disabled={!notes.has(f.id)}
                  title={
                    notes.has(f.id)
                      ? "Show the text read from this file"
                      : "This file was removed"
                  }
                  onClick={() => onOpen(fileTarget(f, turn))}
                >
                  <FileText size={14} aria-hidden="true" />
                  <span>{f.name}</span>
                  <small>{fileSize(f.size)}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="chat-bubble">{turn.question}</div>
        {turn.startedAt && (
          <time
            className="chat-meta"
            dateTime={new Date(turn.startedAt).toISOString()}
          >
            {clockTime(turn.startedAt)}
          </time>
        )}
      </li>
      {turn.status !== "queued" && turn.status !== "dropped" && (
        <li
          className={`chat-message assistant ${turn.status}`}
          aria-label="Assistant"
          aria-busy={running}
        >
          {turn.steps.length > 0 &&
            (running || showSteps ? (
              <div className="chat-activity">
                {!running && (
                  <button
                    type="button"
                    className="activity-toggle"
                    aria-expanded="true"
                    onClick={() => setShowSteps(false)}
                  >
                    <ChevronRight
                      size={13}
                      className="open"
                      aria-hidden="true"
                    />
                    {summarize(tools, notes)}
                  </button>
                )}
                <ol>
                  {turn.steps.map((s, i) => (
                    <StepView
                      key={i}
                      step={s}
                      turn={turn}
                      notes={notes}
                      focusLabel={focusLabel}
                      onOpen={onOpen}
                    />
                  ))}
                </ol>
              </div>
            ) : (
              <button
                type="button"
                className="activity-toggle"
                aria-expanded="false"
                onClick={() => setShowSteps(true)}
              >
                <ChevronRight size={13} aria-hidden="true" />
                {summarize(tools, notes)}
              </button>
            ))}
          {turn.thinking && (
            <Thinking
              text={turn.thinking}
              live={running && !turn.draft && !looking}
              seconds={thoughtSeconds(turn)}
            />
          )}
          {text && (
            <div className="chat-bubble rich" aria-live="off">
              <Rich
                text={text}
                citations={turn.answer?.citations}
                provisional={!turn.answer}
                onCite={(c) => onOpen(citationTarget(c, turn))}
                tail={
                  running ? (
                    <span className="chat-caret" aria-hidden="true" />
                  ) : undefined
                }
              />
            </div>
          )}
          {running && (
            <p className="chat-status" role="status">
              {queued ? (
                <Hourglass size={14} aria-hidden="true" />
              ) : (
                <LoaderCircle size={14} className="spin" aria-hidden="true" />
              )}
              <span>{queued || doing(turn, notes)}</span>
              {clock && !queued && (
                <span className="muted" role="timer" aria-live="off">
                  {clock}
                </span>
              )}
            </p>
          )}
          {turn.status === "failed" && (
            <p className="chat-error" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <Message
                as="span"
                text={
                  turn.error +
                  (text
                    ? " What arrived before that is shown above and is not kept in the conversation."
                    : "")
                }
              />
            </p>
          )}
          {turn.status === "stopped" && (
            <p className="chat-error stopped" role="status">
              Stopped.{" "}
              {text
                ? "The partial answer above is not kept in the conversation."
                : "It is not kept in the conversation."}
            </p>
          )}
          {turn.answer && (
            <>
              {partlyRead(turn.files, tools, notes).map((line) => (
                <p key={line} className="small muted chat-partly">
                  {line}
                </p>
              ))}
              <Sources
                turn={turn}
                citations={turn.answer.citations}
                onOpen={onOpen}
              />
              <div className="chat-actions">
                <button
                  type="button"
                  className="button quiet"
                  onClick={() => onCopy(turn)}
                >
                  <Copy size={15} />
                  Copy
                </button>
                <button
                  type="button"
                  className="button quiet"
                  onClick={() => onSave(turn)}
                >
                  <NotebookPen size={15} />
                  Save as a page
                </button>
                <span className="small muted chat-model">
                  {turn.model}
                  {turn.startedAt && turn.endedAt
                    ? ` · ${Math.max(1, Math.round((turn.endedAt - turn.startedAt) / 1000))} s`
                    : ""}
                  {!turn.answer.citations.length &&
                    !tools.some((s) => s.result?.ranges.length) &&
                    " · no lecture opened"}
                </span>
              </div>
            </>
          )}
        </li>
      )}
    </>
  );
});

/** The page text for "Save as a page": the answer, then each citation. */
export function savedBody(turn: Turn) {
  const a = turn.answer!;
  const cites = a.citations
    .filter((c) => c.noteId)
    .map(
      (c) =>
        `[${c.ref}] ${c.title}${c.startLine ? ` · ${citeLabel(c)}` : ""}${c.verified ? "" : " (not checked)"}`,
    );
  return `${a.text}\n\n${cites.length ? `Sources:\n${cites.join("\n")}\n\n` : ""}Generated with ${turn.model}. Verify against the originals.`;
}
