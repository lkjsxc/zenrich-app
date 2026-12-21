// A model answer as light Markdown (paragraphs, lists, headings, code, bold)
// with its line citations as buttons. Built from React elements only: model
// text never becomes HTML.
import { Fragment, type ReactNode } from "react";
import {
  citationKey,
  citationPattern,
  splitCitations,
  type Citation,
} from "../../ai/citations";
import { lineLabel } from "./activity";

export type CiteHandler = (citation: Citation) => void;

type Context = {
  byKey: Map<string, Citation>;
  onCite?: CiteHandler;
  /** While streaming, references are not checked yet. */
  provisional: boolean;
};

/** Each [S1 L12-L18] marker in `text` paired with its parsed citation. */
export function citationsByKey(text: string, citations: readonly Citation[]) {
  const byKey = new Map<string, Citation>();
  for (const [, id, first, last, bare] of text.matchAll(citationPattern())) {
    const key = citationKey(id, first, last, bare);
    if (byKey.has(key) || byKey.size >= citations.length) continue;
    byKey.set(key, citations[byKey.size]);
  }
  return byKey;
}

export function citeLabel(c: Pick<Citation, "startLine" | "endLine">) {
  return c.startLine ? lineLabel(c.startLine, c.endLine) : "";
}

export function citeState(c: Citation) {
  return !c.noteId ? "unknown" : c.verified ? "verified" : "unverified";
}

function Chip({ marker, ctx }: { marker: RegExpMatchArray; ctx: Context }) {
  const [, id, first, last, bare] = marker;
  const c = ctx.byKey.get(citationKey(id, first, last, bare));
  const ref = (id ?? bare ?? "").slice(0, 24);
  // A checked chip shows the checked lines (blank edges trimmed).
  const range =
    c && !ctx.provisional && c.verified
      ? citeLabel(c)
      : first
        ? lineLabel(Number(first), Number(last ?? first))
        : "";
  if (ctx.provisional || !c)
    return (
      <span className="cite pending" title="Checked when the answer finishes">
        <span className="cite-ref">{ref}</span>
        {range && <span className="cite-lines">{range}</span>}
      </span>
    );
  const state = citeState(c);
  const title =
    state === "unknown"
      ? "This reference does not match any page the assistant could read."
      : state === "verified"
        ? `${c.title} · ${citeLabel(c)}: open these lines`
        : `${c.title}${c.startLine ? ` · ${citeLabel(c)}` : ""}: not among the lines the assistant read for this answer`;
  return (
    <button
      type="button"
      className={`cite ${state}`}
      title={title}
      aria-label={`Source ${ref}${range ? " " + range : ""}, ${state === "verified" ? "checked" : state === "unknown" ? "unknown source" : "not checked"}`}
      disabled={state === "unknown"}
      onClick={() => ctx.onCite?.(c)}
    >
      <span className="cite-ref">{ref}</span>
      {range && <span className="cite-lines">{range}</span>}
    </button>
  );
}

function emphasis(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(
    /\*\*([^*\n]+?)\*\*|`([^`\n]+)`|(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])/g,
  )) {
    if (m.index! > at) out.push(text.slice(at, m.index));
    const k = `${key}e${m.index}`;
    out.push(
      m[1] !== undefined ? (
        <strong key={k}>{m[1]}</strong>
      ) : m[2] !== undefined ? (
        <code key={k}>{m[2]}</code>
      ) : (
        <em key={k}>{m[3]}</em>
      ),
    );
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function inline(text: string, ctx: Context, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(citationPattern())) {
    if (m.index! > at) out.push(...emphasis(text.slice(at, m.index), key + at));
    out.push(<Chip key={`${key}m${m.index}`} marker={m} ctx={ctx} />);
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push(...emphasis(text.slice(at), key + at));
  return out;
}

type Block =
  | { kind: "p" | "quote"; lines: string[] }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "h"; text: string }
  | { kind: "code"; text: string }
  | { kind: "hr" };

export function blocks(text: string): Block[] {
  const out: Block[] = [];
  let fence: string[] | undefined;
  const last = () => out.at(-1);
  for (const raw of text.split(/\r?\n/)) {
    if (fence) {
      if (/^\s*```/.test(raw)) {
        out.push({ kind: "code", text: fence.join("\n") });
        fence = undefined;
      } else fence.push(raw);
      continue;
    }
    if (/^\s*```/.test(raw)) {
      fence = [];
      continue;
    }
    const line = raw.trimEnd();
    if (!line.trim()) {
      out.push({ kind: "p", lines: [] });
      continue;
    }
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^\s{0,3}#{1,6}\s+(.*)$/)))
      out.push({ kind: "h", text: m[1] });
    else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line))
      out.push({ kind: "hr" });
    else if ((m = line.match(/^\s*[-*•・]\s+(.*)$/))) {
      const l = last();
      if (l?.kind === "ul") l.items.push(m[1]);
      else out.push({ kind: "ul", items: [m[1]] });
    } else if ((m = line.match(/^\s*\d{1,3}[.)]\s+(.*)$/))) {
      const l = last();
      if (l?.kind === "ol") l.items.push(m[1]);
      else out.push({ kind: "ol", items: [m[1]] });
    } else if ((m = line.match(/^\s*>\s?(.*)$/))) {
      const l = last();
      if (l?.kind === "quote") l.lines.push(m[1]);
      else out.push({ kind: "quote", lines: [m[1]] });
    } else {
      const l = last();
      if (l?.kind === "p" && l.lines.length) l.lines.push(line);
      else out.push({ kind: "p", lines: [line] });
    }
  }
  // An unclosed fence while streaming still shows as code.
  if (fence) out.push({ kind: "code", text: fence.join("\n") });
  return out.filter((b) => b.kind !== "p" || b.lines.length);
}

export function Rich({
  text,
  citations = [],
  onCite,
  provisional = false,
  tail,
}: {
  text: string;
  citations?: readonly Citation[];
  onCite?: CiteHandler;
  provisional?: boolean;
  /** Shown after the last word, such as the streaming caret. */
  tail?: ReactNode;
}) {
  text = splitCitations(text);
  const ctx: Context = {
    byKey: citationsByKey(text, citations),
    onCite,
    provisional,
  };
  const list = blocks(text);
  return (
    <>
      {list.map((b, i) => {
        const k = String(i);
        const end = i === list.length - 1 ? tail : null;
        switch (b.kind) {
          case "h":
            return (
              <h4 key={k}>
                {inline(b.text, ctx, k)}
                {end}
              </h4>
            );
          case "hr":
            return (
              <Fragment key={k}>
                <hr />
                {end}
              </Fragment>
            );
          case "code":
            return (
              <pre key={k}>
                <code>{b.text}</code>
                {end}
              </pre>
            );
          case "ul":
          case "ol": {
            const List = b.kind;
            return (
              <List key={k}>
                {b.items.map((item, j) => (
                  <li key={j}>
                    {inline(item, ctx, `${k}.${j}`)}
                    {j === b.items.length - 1 && end}
                  </li>
                ))}
              </List>
            );
          }
          case "quote":
          case "p": {
            const body = b.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(line, ctx, `${k}.${j}`)}
                {j === b.lines.length - 1 && end}
              </Fragment>
            ));
            return b.kind === "p" ? (
              <p key={k}>{body}</p>
            ) : (
              <blockquote key={k}>{body}</blockquote>
            );
          }
        }
      })}
    </>
  );
}
