// Review's home: every deck with what is due, and one next step.
import { useState } from "react";
import {
  ChevronRight,
  FileUp,
  FolderPlus,
  Layers3,
  Plus,
  Sparkles,
  Download,
} from "lucide-react";
import { useApp } from "../context";
import { reviewQueue } from "../../core/review";
import { cardsCsv } from "../../core/card-csv";
import { download } from "../../core/portable";
import { Empty, PageTitle } from "../shared";
import { MenuButton } from "../Menu";
import { CardDialog, DeckNameDialog, ImportDialog } from "./dialogs";
import { queueLine, retentionOf, show, type DeckKey } from "./model";

type Open = "card" | "deck" | "import" | null;

export function Decks() {
  const { cards, decks, notes, settings, go, run } = useApp();
  const [open, setOpen] = useState<Open>(null);
  const now = Date.now();
  const all = reviewQueue(cards, undefined, now);
  const rows: { key: DeckKey; name: string; q: typeof all }[] = decks.map(
    (d) => ({ key: d.id, name: d.name, q: reviewQueue(cards, d.id, now) }),
  );
  const unfiled = reviewQueue(cards, null, now);
  if (unfiled.total) rows.push({ key: null, name: "No deck", q: unfiled });
  const canGenerate = notes.some((n) => n.body.trim());
  const review = (deck: DeckKey) =>
    show({ kind: "session", deck, back: "decks" });
  const generate = () =>
    show({ kind: "generate", deck: undefined, back: "decks" });
  const dialogs = (
    <>
      {open === "card" && <CardDialog onClose={() => setOpen(null)} />}
      {open === "deck" && (
        <DeckNameDialog
          onClose={() => setOpen(null)}
          onDone={(d) => show({ kind: "deck", deck: d.id })}
        />
      )}
      {open === "import" && <ImportDialog onClose={() => setOpen(null)} />}
    </>
  );

  if (!cards.length && !decks.length)
    return (
      <>
        <PageTitle
          title="Review"
          description="Cards come back just before you would forget them."
        />
        <section className="panel">
          <Empty
            icon={Layers3}
            title="What's one thing worth remembering?"
            action={
              <div className="button-row center">
                <button
                  className={
                    "button " + (canGenerate ? "primary" : "secondary")
                  }
                  onClick={generate}
                  disabled={!canGenerate}
                >
                  <Sparkles size={16} />
                  Make cards from pages
                </button>
                <button
                  className={
                    "button " + (canGenerate ? "secondary" : "primary")
                  }
                  onClick={() => setOpen("card")}
                >
                  <Plus size={16} />
                  Write a card
                </button>
                <button
                  className="button quiet"
                  onClick={() => setOpen("import")}
                >
                  <FileUp size={16} />
                  Import a file
                </button>
              </div>
            }
          >
            {canGenerate
              ? "Let AI suggest question-and-answer cards from your Library pages, each quoting its source, or write your own."
              : "Write a question and its answer. Save a lecture or reading in Library to make cards from it with AI."}
          </Empty>
        </section>
        {dialogs}
      </>
    );

  return (
    <>
      <PageTitle
        title="Review"
        description="Cards come back just before you would forget them."
        action={
          all.due.length > 0 ? (
            <button
              className="button primary"
              onClick={() => review(undefined)}
            >
              Review {all.due.length} {all.due.length === 1 ? "card" : "cards"}
            </button>
          ) : (
            <button
              className="button secondary"
              onClick={() => setOpen("card")}
            >
              <Plus size={16} />
              New card
            </button>
          )
        }
      />
      <section className="panel deck-panel" aria-labelledby="decks-heading">
        <div className="panel-heading">
          <h2 id="decks-heading">Decks</h2>
          <div className="button-row">
            <button
              className="button secondary"
              onClick={generate}
              disabled={!canGenerate}
              title={
                canGenerate
                  ? undefined
                  : "Save a page with text in Library first"
              }
            >
              <Sparkles size={16} />
              <span className="hide-narrow">Make cards</span>
            </button>
            <MenuButton
              label="More review actions"
              items={[
                ...(all.due.length
                  ? [
                      {
                        label: "New card",
                        icon: <Plus size={16} />,
                        run: () => setOpen("card"),
                      },
                    ]
                  : []),
                {
                  label: "New deck",
                  icon: <FolderPlus size={16} />,
                  run: () => setOpen("deck"),
                },
                {
                  label: "Import cards…",
                  icon: <FileUp size={16} />,
                  run: () => setOpen("import"),
                },
                {
                  label: "Export all cards (CSV)",
                  icon: <Download size={16} />,
                  run: () =>
                    void run(
                      () =>
                        download(
                          "zenrich-cards.csv",
                          cardsCsv(cards, decks),
                          "text/csv",
                        ),
                      "Cards exported.",
                    ),
                },
              ]}
            />
          </div>
        </div>
        {rows.length ? (
          <ul className="deck-list">
            {rows.map((r) => (
              <li key={r.key ?? "none"} className="deck-row">
                <button
                  className="deck-open"
                  onClick={() => show({ kind: "deck", deck: r.key })}
                >
                  <span className="deck-name">{r.name}</span>
                  <small>{queueLine(r.q, now)}</small>
                </button>
                {r.q.due.length > 0 ? (
                  <button
                    className="button secondary deck-review"
                    onClick={() => review(r.key)}
                    aria-label={`Review ${r.name}: ${r.q.due.length} ready`}
                  >
                    Review
                    <span className="count">{r.q.due.length}</span>
                  </button>
                ) : (
                  <ChevronRight
                    size={18}
                    className="deck-chevron"
                    aria-hidden
                  />
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">
            No cards yet. Add a card or make some from pages.
          </p>
        )}
      </section>
      <p className="footnote review-footnote">
        Scheduled to keep about {Math.round(retentionOf(settings) * 100)}% of
        cards in memory.{" "}
        <button className="text-link inline" onClick={() => go("settings")}>
          Change in Settings
        </button>
      </p>
      {dialogs}
    </>
  );
}
