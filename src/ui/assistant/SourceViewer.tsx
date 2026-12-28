// The cited page beside the chat, scrolled to the cited lines. Line numbers
// are the same 1-based coordinates the assistant read (linesOf(note.body)).
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  FileText,
  X,
} from "lucide-react";
import { useApp } from "../context";
import { locate, type Target } from "../../ai/assistant-session";
import type { ChatNote } from "../../ai/chat";
import { lineLabel } from "./activity";

// Lines shown around the cited range; more on request, so a transcript with
// tens of thousands of lines does not render all at once.
const AROUND = 40;
const MORE = 200;
// A long single-line transcript shows this much text around the cited part.
const LONG_LINE = 4000;
const WINDOW = 1500;
// A cited line this long wraps many times: mark the cited part, not all of it.
const WRAPS = 800;

export function SourceViewer({
  target,
  files = [],
  onClose,
}: {
  target: Target;
  /** Files of this conversation, which are not in Library. */
  files?: readonly ChatNote[];
  onClose: () => void;
}) {
  const { notes, openInLibrary } = useApp();
  const found = locate(target, [...files, ...notes]);
  const file = files.some((f) => f.id === target.noteId);
  const anchor = found.state === "missing" ? 0 : found.startLine;
  const total = found.state === "missing" ? 0 : found.lines.length;
  const centre = anchor || 1;
  const [from, setFrom] = useState(Math.max(1, centre - AROUND));
  const [to, setTo] = useState(
    Math.min(
      total,
      (found.state === "missing" ? 0 : found.endLine || centre) + AROUND,
    ),
  );
  const [whole, setWhole] = useState(false);
  const mark = useRef<HTMLElement | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const key = `${target.noteId}:${target.startLine}:${target.endLine}`;
  useEffect(() => {
    close.current?.focus({ preventScroll: true });
  }, [key]);
  useEffect(() => {
    // The highlight is centred; an unhighlighted page starts at the top.
    // A long line's cited part can be taller than the pane: start at it.
    if (mark.current)
      mark.current.scrollIntoView?.({
        block: mark.current.tagName === "MARK" ? "start" : "center",
      });
    else body.current?.scrollTo?.({ top: 0 });
  }, [key, found.state]);

  const hint = {
    current: {
      icon: CheckCircle2,
      text: "Checked: the assistant read these lines for this answer.",
    },
    unverified: {
      icon: AlertTriangle,
      text: "Not checked: the assistant did not read these lines for this answer. Compare before relying on it.",
    },
    moved: {
      icon: AlertTriangle,
      text:
        found.state === "moved" &&
        (found.startLine !== target.startLine ||
          found.endLine !== target.endLine)
          ? `This page was edited after the answer. The cited text is now at ${lineLabel(found.startLine, found.endLine)}.`
          : "This page was edited after the answer. The cited text is unchanged.",
    },
    stale: {
      icon: AlertTriangle,
      text: target.excerpt
        ? "This page was edited after the answer and the cited text is no longer in it. Below is what was cited, then the page as it is now."
        : "This page was edited after the answer, so line numbers may have moved. Showing the page as it is now.",
    },
    whole: {
      icon: FileText,
      text: "The text read from this file on this computer. The assistant opens the parts it needs.",
    },
    missing: {
      icon: AlertTriangle,
      text: "This page was deleted or archived after the answer.",
    },
  }[found.state];
  const Icon = hint.icon;

  function lineView(n: number, text: string) {
    const hit =
      found.state !== "missing" &&
      found.startLine > 0 &&
      n >= found.startLine &&
      n <= found.endLine;
    const first = hit && n === found.startLine;
    let content: ReactNode = text || " ";
    let marked = false;
    const long = text.length > LONG_LINE;
    const wraps =
      hit &&
      found.startLine === found.endLine &&
      text.length > WRAPS &&
      target.excerpt.length < text.length;
    if (hit && (long || wraps)) {
      // Find the cited part inside a long line, then trim around it.
      const probe = target.excerpt.slice(0, 200);
      const at = probe ? text.indexOf(probe) : -1;
      const start = at >= 0 ? at : 0;
      const end =
        at >= 0 ? Math.min(text.length, at + target.excerpt.length) : 0;
      const lo = whole || !long ? 0 : Math.max(0, start - WINDOW);
      const hi =
        whole || !long ? text.length : Math.min(text.length, end + WINDOW);
      marked = first && end > start;
      content = (
        <>
          {lo > 0 && "…"}
          {text.slice(lo, start)}
          {end > start && (
            <mark ref={marked ? (m) => void (mark.current = m) : undefined}>
              {text.slice(start, end)}
            </mark>
          )}
          {text.slice(Math.max(start, end), hi)}
          {hi < text.length && "…"}
        </>
      );
    } else if (!hit && text.length > LONG_LINE && !whole)
      content = text.slice(0, LONG_LINE) + "…";
    return (
      <div
        key={n}
        className={
          "source-line" +
          (hit ? " hit" : "") +
          (long || (wraps && marked) ? " long" : "")
        }
        ref={first && !marked ? (el) => void (mark.current = el) : undefined}
      >
        <span className="source-no" aria-hidden="true">
          {n}
        </span>
        <span className="source-text">{content}</span>
      </div>
    );
  }

  const lines = found.state === "missing" ? [] : found.lines;
  return (
    <aside className="source-viewer" aria-label="Cited source">
      <header className="source-head">
        <div>
          <strong>
            {found.state === "missing" ? target.title : found.note.title}
          </strong>
          <small>
            {[
              found.state === "missing" ? target.course : found.note.course,
              target.label,
              target.startLine
                ? lineLabel(target.startLine, target.endLine)
                : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </div>
        <button
          ref={close}
          type="button"
          className="icon-button"
          aria-label="Close source"
          title="Close (Esc)"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </header>
      <p className={`source-hint ${found.state}`} role="status">
        <Icon size={15} aria-hidden="true" />
        {hint.text}
      </p>
      <div
        className="source-body"
        ref={body}
        tabIndex={0}
        role="region"
        aria-label={`Lines ${from} to ${to}`}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
      >
        {(found.state === "stale" || found.state === "missing") &&
          target.excerpt && (
            <figure className="source-cited">
              <figcaption>
                Cited {lineLabel(target.startLine, target.endLine)} when
                answered
              </figcaption>
              <pre>{target.excerpt}</pre>
            </figure>
          )}
        {from > 1 && (
          <button
            type="button"
            className="button quiet source-more"
            onClick={() => setFrom(Math.max(1, from - MORE))}
          >
            Show earlier lines ({from - 1} above)
          </button>
        )}
        {lines.slice(from - 1, to).map((text, i) => lineView(from + i, text))}
        {to < total && (
          <button
            type="button"
            className="button quiet source-more"
            onClick={() => setTo(Math.min(total, to + MORE))}
          >
            Show later lines ({total - to} below)
          </button>
        )}
        {lines.some((l) => l.length > LONG_LINE) && (
          <button
            type="button"
            className="button quiet source-more"
            onClick={() => setWhole(!whole)}
          >
            {whole ? "Shorten long lines" : "Show long lines in full"}
          </button>
        )}
      </div>
      {found.state !== "missing" && (
        <footer className="source-foot">
          <span className="small muted">
            {total.toLocaleString()} {total === 1 ? "line" : "lines"}
          </span>
          {!file && (
            <button
              type="button"
              className="button quiet"
              onClick={() => openInLibrary(found.note.id)}
            >
              Open in Library
              <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          )}
        </footer>
      )}
    </aside>
  );
}
