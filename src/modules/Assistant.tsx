import { assistantContext } from "../ai/assistant-context";
import { useState } from "react";
import { Sparkles, ArrowUpRight, Send } from "lucide-react";
import { useApp } from "../ui/context";
import { PageTitle, Field } from "../ui/shared";
import { generate } from "../ai/providers";
import {
  AiActions,
  AiDestination,
  AiResult,
  RequestPreview,
  useAiRun,
  type AiAnswer,
} from "../ui/AiRun";
import { SummaryForm } from "../ui/Summary";

type Mode = "ask" | "summarize";
const modes: { id: Mode; name: string }[] = [
  { id: "ask", name: "Ask a question" },
  { id: "summarize", name: "Summarize" },
];

export function Assistant() {
  const { notes, go } = useApp(),
    [mode, setMode] = useState<Mode>("ask"),
    [question, setQuestion] = useState(""),
    [selected, setSelected] = useState<string[]>([]),
    [answer, setAnswer] = useState<AiAnswer | null>(null);
  const ai = useAiRun();
  const p = ai.provider;
  const sources = notes.filter((n) => selected.includes(n.id));
  const {
    sources: excerpts,
    prompt,
    error: contextError,
  } = assistantContext(question, sources, p.contextChars);
  const courses = new Set(sources.map((s) => s.course));
  function send() {
    if (!question.trim() || contextError) return;
    setAnswer(null);
    void ai.start(async (signal) => {
      const text = await generate(p, prompt, signal);
      setAnswer({
        heading: "A starting point for your thinking",
        text,
        sources: excerpts.map((s) => ({
          id: s.id,
          title: `[${s.label}] ${s.title}`,
        })),
        model: ai.model,
        save: { title: question },
      });
    }, "Try fewer sources or a shorter question.");
  }
  return (
    <>
      <PageTitle
        title="AI assistant"
        description="Ask questions about selected materials, or summarize them."
        action={
          <button className="button secondary" onClick={() => go("settings")}>
            Configure AI
            <ArrowUpRight size={16} />
          </button>
        }
      />
      <div className="assistant-grid">
        <section className="panel question-panel">
          <div className="panel-heading">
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
                  disabled={ai.busy}
                  onClick={() => setMode(m.id)}
                >
                  {m.name}
                </button>
              ))}
            </div>
            <Sparkles size={22} />
          </div>
          {mode === "summarize" ? (
            <>
              <p className="muted small summary-intro">
                The main points of the selected sources, each one cited with
                [S1], [S2] so you can check it against the original.
              </p>
              <SummaryForm
                ai={ai}
                sources={sources}
                course={courses.size === 1 ? [...courses][0] : undefined}
                empty="Pick at least one source to summarize."
                onAnswer={setAnswer}
              />
            </>
          ) : (
            <>
              <div className="prompt-chips">
                {[
                  "Explain the key ideas and their connections.",
                  "Help me test my understanding.",
                  "Help me outline a report using these sources.",
                ].map((q) => (
                  <button key={q} onClick={() => setQuestion(q)}>
                    {q}
                  </button>
                ))}
              </div>
              <Field label="Your question">
                <textarea
                  rows={6}
                  value={question}
                  maxLength={8000}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="What feels unclear? What would you like to connect?"
                />
              </Field>
              <RequestPreview provider={p} prompt={prompt} />
              <AiDestination
                ai={ai}
                shares="this question and the full selected materials"
              />
              {contextError && (
                <p role="alert" className="inline-error">
                  {contextError}
                </p>
              )}
              <AiActions
                ai={ai}
                label={ai.local ? "Ask" : "Send to selected provider"}
                icon={<Send size={16} />}
                disabled={!question.trim() || !!contextError}
                hint={
                  !selected.length
                    ? "Pick at least one source to ground the answer."
                    : !question.trim()
                      ? "Write a question to continue."
                      : ""
                }
                onSend={send}
              />
            </>
          )}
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
              : " or increase it in Settings → AI and transcription → Advanced."}{" "}
            Audio and private account details are never attached automatically.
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
            {!notes.some((n) => n.body.trim()) && (
              <p className="inset muted">
                Add notes or import readings in Library to ground your answers
                in course materials.
              </p>
            )}
          </div>
        </section>
      </div>
      {answer && <AiResult answer={answer} />}
    </>
  );
}
