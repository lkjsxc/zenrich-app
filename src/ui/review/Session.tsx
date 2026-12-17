// One review session over a deck: question, Show answer, then four grades
// with the exact time each would schedule. Keys work while the session has
// focus: Space shows the answer, 1–4 grade, Ctrl+Z undoes the last grade.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, BookOpen, CheckCircle2, Pencil, Undo2 } from "lucide-react";
import { useApp } from "../context";
import {
  gradeCard,
  grades,
  reviewCard,
  reviewQueue,
  undoGrade,
  type Grade,
} from "../../core/review";
import type { Card } from "../../core/schema";
import { Empty } from "../shared";
import { CardDialog } from "./dialogs";
import { deckName, retentionOf, show, span, type DeckKey } from "./model";

const names: Record<Grade, string> = {
  again: "Again",
  hard: "Hard",
  good: "Good",
  easy: "Easy",
};

export function Session({
  deck,
  back,
}: {
  deck: DeckKey;
  back: "decks" | "deck";
}) {
  const { cards, decks, settings, run, notify, openInLibrary } = useApp();
  const retention = retentionOf(settings);
  // Cards graded Again come back in this session once they are due again.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  const [last, setLast] = useState<{ prev: Card; next: Card } | null>(null);
  const queue = reviewQueue(cards, deck, now);
  // Until the saved grade arrives, the list still holds the card as it was.
  const due = queue.due.filter(
    (c) =>
      !last ||
      c.id !== last.prev.id ||
      c.due !== last.prev.due ||
      c.reviews !== last.prev.reviews,
  );
  const [currentId, setCurrentId] = useState<string | null>(null);
  const card = due.find((c) => c.id === currentId) ?? due[0] ?? null;
  const [revealed, setRevealed] = useState(false);
  const [done, setDone] = useState(0);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLElement>(null);
  const leave = () =>
    show(back === "deck" ? { kind: "deck", deck } : { kind: "decks" });

  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);
  // Keep the card on screen until it is graded, even when time moves on.
  useEffect(() => {
    if (card && card.id !== currentId) setCurrentId(card.id);
  }, [card, currentId]);

  async function grade(g: Grade) {
    if (!card || !revealed || busy) return;
    setBusy(true);
    const t = Date.now();
    let next: Card | undefined;
    const ok = await run(async () => {
      next = await gradeCard(card, g, t, retention);
    });
    setBusy(false);
    if (!ok || !next) return;
    setLast({ prev: card, next });
    setDone((n) => n + 1);
    setRevealed(false);
    setCurrentId(null);
    setNow(t);
    root.current?.focus({ preventScroll: true });
  }

  async function undo() {
    if (!last || busy) return;
    setBusy(true);
    const ok = await undoGrade(last.prev, last.next).catch(() => false);
    setBusy(false);
    if (!ok) {
      notify("That card changed since, so the grade stays.");
      setLast(null);
      return;
    }
    setDone((n) => Math.max(0, n - 1));
    setCurrentId(last.prev.id);
    setRevealed(true);
    setLast(null);
    setNow(Date.now());
    notify("Grade undone.");
  }

  function onKey(e: React.KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (editing || t.closest("input, textarea, select, dialog")) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      void undo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (
      !revealed &&
      (e.key === " " || (e.key === "Enter" && t === root.current))
    ) {
      e.preventDefault();
      setRevealed(true);
    } else if (revealed && /^[1-4]$/.test(e.key)) {
      e.preventDefault();
      void grade(grades[Number(e.key) - 1]);
    }
  }

  const left = due.length;
  const progress = done + left ? done / (done + left) : 1;
  const name = deckName(deck, decks);
  const cardDeck = card?.deckId
    ? decks.find((d) => d.id === card.deckId)?.name
    : undefined;
  return (
    <section
      className="review-session"
      ref={root}
      tabIndex={-1}
      aria-label={`Reviewing ${name}`}
      onKeyDown={onKey}
    >
      <div className="session-bar">
        <button className="button quiet" onClick={leave}>
          <ArrowLeft size={16} />
          {back === "deck" ? name : "Decks"}
        </button>
        <div className="session-progress">
          <span className="session-count">
            {done} done · {left} left
          </span>
          <span
            className="meter"
            role="progressbar"
            aria-label="Session progress"
            aria-valuemin={0}
            aria-valuemax={done + left}
            aria-valuenow={done}
          >
            <span style={{ width: `${Math.round(progress * 100)}%` }} />
          </span>
        </div>
        {last && (
          <button
            className="button quiet"
            onClick={() => void undo()}
            title="Undo the last grade (Ctrl+Z)"
          >
            <Undo2 size={16} />
            Undo
          </button>
        )}
      </div>
      {card ? (
        <article className="review-card panel" key={card.id}>
          <div className="review-card-top">
            <p className="meta-label">
              {[...new Set([deck === undefined && cardDeck, card.course])]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <button
              className="icon-button"
              aria-label="Edit card"
              title="Edit card"
              onClick={() => setEditing(true)}
            >
              <Pencil size={16} />
            </button>
          </div>
          <p className="review-question">{card.front}</p>
          {revealed ? (
            <>
              <div className="review-answer">{card.back}</div>
              {card.citation && (
                <figure className="review-citation">
                  <blockquote>{card.citation.quote}</blockquote>
                  <figcaption>
                    {card.citation.noteId ? (
                      <button
                        className="text-link"
                        onClick={() => openInLibrary(card.citation!.noteId!)}
                      >
                        <BookOpen size={14} />
                        {card.citation.title}
                      </button>
                    ) : (
                      card.citation.title
                    )}
                  </figcaption>
                </figure>
              )}
              <div
                className="grade-row"
                role="group"
                aria-label="How well did you remember?"
              >
                {grades.map((g, i) => {
                  const t = Date.now();
                  let when = "";
                  try {
                    when = span(reviewCard(card, g, t, retention).due - t);
                  } catch {}
                  return (
                    <button
                      key={g}
                      className={
                        "grade button " +
                        (g === "good" ? "primary" : "secondary")
                      }
                      disabled={busy}
                      onClick={() => void grade(g)}
                      aria-keyshortcuts={String(i + 1)}
                    >
                      <span>{names[g]}</span>
                      <small>{when}</small>
                    </button>
                  );
                })}
              </div>
              <p className="review-keys" aria-hidden="true">
                <kbd>1</kbd>–<kbd>4</kbd> to grade
              </p>
            </>
          ) : (
            <>
              <button
                className="button primary reveal"
                onClick={() => setRevealed(true)}
                aria-keyshortcuts="Space"
              >
                Show answer
              </button>
              <p className="review-keys" aria-hidden="true">
                <kbd>Space</kbd>
              </p>
            </>
          )}
        </article>
      ) : (
        <section className="panel">
          <Empty
            icon={CheckCircle2}
            title={done ? "Done for now" : "Nothing to review here"}
            action={
              <button className="button primary" onClick={leave}>
                Back to {back === "deck" ? name : "decks"}
              </button>
            }
          >
            {[
              done
                ? `You reviewed ${done} ${done === 1 ? "card" : "cards"}.`
                : "",
              queue.nextDue !== undefined
                ? `The next one is due in ${span(queue.nextDue - now)}.`
                : "",
            ]
              .filter(Boolean)
              .join(" ") || "Add cards to this deck to start."}
          </Empty>
        </section>
      )}
      {editing && card && (
        <CardDialog card={card} onClose={() => setEditing(false)} />
      )}
    </section>
  );
}
