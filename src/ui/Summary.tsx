// A source-grounded summary of one or more Library pages, on the provider
// chosen in Settings. Used by the Assistant (selected sources), and by the
// Library editor, a finished transcript in Lectures and Archive (one page).
import { useState } from "react";
import { ListChecks, RotateCcw, X } from "lucide-react";
import { summarize, summaryContext, type SummarySource } from "../ai/summary";
import {
  AiActions,
  AiDestination,
  AiResult,
  RequestPreview,
  useAiRun,
  type AiAnswer,
  type AiRun,
} from "./AiRun";
import { useHeld } from "../ai/runs";
import { IconButton, Message } from "./shared";

const lengths = [
  { id: "short", name: "Short", maxChars: 400 },
  { id: "medium", name: "Medium", maxChars: 1200 },
  { id: "detailed", name: "Detailed", maxChars: undefined },
] as const;
export const languages = [
  { id: "", name: "Same as the sources" },
  { id: "Japanese", name: "日本語" },
  { id: "English", name: "English" },
] as const;
type Length = (typeof lengths)[number]["id"];
type Language = (typeof languages)[number]["id"];
type Choice = { length: Length; language: Language };

// The last choice is shared by every summary on this device.
const KEY = "zenrich-summary";
function loadChoice(): Choice {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      length: lengths.some((l) => l.id === saved.length)
        ? saved.length
        : "medium",
      language: languages.some((l) => l.id === saved.language)
        ? saved.language
        : "",
    };
  } catch {
    return { length: "medium", language: "" };
  }
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: readonly { id: T; name: string }[];
  onChange: (value: T) => void;
  disabled: boolean;
}) {
  return (
    <div className="summary-choice">
      <span className="summary-choice-label" id={`summary-${label}`}>
        {label}
      </span>
      <div
        className="segmented"
        role="radiogroup"
        aria-labelledby={`summary-${label}`}
      >
        {options.map((o) => (
          <button
            type="button"
            key={o.id}
            role="radio"
            aria-checked={value === o.id}
            className={value === o.id ? "selected" : ""}
            disabled={disabled}
            onClick={() => onChange(o.id)}
          >
            {o.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function saveTitle(sources: readonly SummarySource[]) {
  const first = sources[0]?.title ?? "";
  return sources.length > 1
    ? `Summary: ${first} and ${sources.length - 1} more`
    : `Summary: ${first}`;
}

export function SummaryForm({
  ai,
  sources,
  course,
  empty,
  onAnswer,
}: {
  ai: AiRun;
  sources: readonly SummarySource[];
  /** Course for the saved page when every source shares one. */
  course?: string;
  /** Shown instead of the input error when there is nothing to summarize. */
  empty: string;
  onAnswer: (answer: AiAnswer) => void;
}) {
  const [choice, setChoice] = useState(loadChoice);
  const update = (next: Partial<Choice>) => {
    const value = { ...choice, ...next };
    setChoice(value);
    try {
      localStorage.setItem(KEY, JSON.stringify(value));
    } catch {}
  };
  const options = {
    language: choice.language || undefined,
    maxChars: lengths.find((l) => l.id === choice.length)?.maxChars,
  };
  const context = summaryContext(ai.provider, sources, options);
  const nothing = !sources.length || sources.every((s) => !s.body.trim());
  const hint = nothing
    ? empty
    : options.maxChars
      ? `Asks for at most ${options.maxChars.toLocaleString()} characters, citations included.`
      : "Asks for every main point, with citations.";
  return (
    <div className="summary-form">
      <div className="summary-choices">
        <Segmented
          label="Length"
          value={choice.length}
          options={lengths}
          disabled={ai.busy}
          onChange={(length) => update({ length })}
        />
        <Segmented
          label="Language"
          value={choice.language}
          options={languages}
          disabled={ai.busy}
          onChange={(language) => update({ language })}
        />
      </div>
      <RequestPreview provider={ai.provider} prompt={context.prompt} />
      <AiDestination
        ai={ai}
        shares={
          sources.length === 1 ? "the full page" : "the full selected pages"
        }
      />
      {context.error && !nothing && (
        <Message role="alert" text={context.error} />
      )}
      <AiActions
        ai={ai}
        label="Summarize"
        icon={<ListChecks size={16} />}
        disabled={!!context.error}
        hint={hint}
        onSend={() =>
          void ai.start(async (signal) => {
            const text = await summarize(ai.provider, sources, signal, options);
            signal.throwIfAborted();
            onAnswer({
              heading: "Summary",
              text,
              sources: context.sources.map((s) => ({
                id: s.id,
                title: `[${s.label}] ${s.title}`,
              })),
              model: ai.model,
              save: { title: saveTitle(sources), course },
            });
          }, "Try a shorter length or fewer pages.")
        }
      />
    </div>
  );
}

/** Summarize one page or material in place, below the button that opened it. */
export function SourceSummary({
  source,
  course,
  heading = "Summarize this page",
  empty = "This page needs text to summarize.",
  onClose,
}: {
  source: SummarySource;
  course?: string;
  heading?: string;
  empty?: string;
  onClose: () => void;
}) {
  // Under the heading too: a lecture's material and its Library page can
  // share an id but not their text.
  const key = `summary:${heading}:${source.id}`,
    ai = useAiRun(key),
    [answer, setAnswer] = useHeld<AiAnswer | null>(key, null);
  return (
    <section className="page-summary" aria-label={heading}>
      <span className="page-summary-close">
        <IconButton
          label="Close summary"
          onClick={() => {
            setAnswer(null);
            onClose();
          }}
          disabled={ai.busy}
        >
          <X size={17} />
        </IconButton>
      </span>
      {answer ? (
        <AiResult
          answer={answer}
          inline
          extra={
            <button className="button quiet" onClick={() => setAnswer(null)}>
              <RotateCcw size={16} />
              Redo
            </button>
          }
        />
      ) : (
        <>
          <div className="panel-heading">
            <h2>{heading}</h2>
          </div>
          <SummaryForm
            ai={ai}
            sources={[source]}
            course={course || undefined}
            empty={empty}
            onAnswer={setAnswer}
          />
        </>
      )}
    </section>
  );
}
