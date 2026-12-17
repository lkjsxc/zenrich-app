// One deck: what is due, its actions, and its cards to search and edit.
import { useEffect, useState } from "react";
import {
  ArchiveIcon,
  ArrowLeft,
  ArrowRightLeft,
  Download,
  FileUp,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  TextCursorInput,
} from "lucide-react";
import { useApp } from "../context";
import { resetCard, reviewQueue } from "../../core/review";
import { cardsCsv } from "../../core/card-csv";
import { download } from "../../core/portable";
import { db } from "../../core/db";
import type { Card } from "../../core/schema";
import { MenuButton } from "../Menu";
import {
  CardDialog,
  DeckNameDialog,
  DeleteDeckDialog,
  ImportDialog,
  MoveDialog,
} from "./dialogs";
import { deckName, dueLabel, queueLine, show, type DeckKey } from "./model";

const PAGE = 100;
type Open =
  | { kind: "new" | "import" | "rename" | "delete" }
  | { kind: "edit" | "move"; card: Card }
  | null;

export function DeckPage({ deck }: { deck: DeckKey }) {
  const { cards, decks, notes, run } = useApp();
  const [open, setOpen] = useState<Open>(null);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const now = Date.now();
  const q = reviewQueue(cards, deck, now);
  const own = decks.find((d) => d.id === deck);
  const name = deckName(deck, decks);
  // A deleted deck (here or in another window) falls back to the list. A
  // deck just created may not have reached the list yet, so ask the store.
  const missing = typeof deck === "string" && !own;
  useEffect(() => {
    if (!missing) return;
    let live = true;
    void db.decks.get(deck).then((d) => {
      if (live && !d) show({ kind: "decks" });
    });
    return () => {
      live = false;
    };
  }, [missing, deck]);
  if (missing) return null;
  const inDeck = cards
    .filter((c) => deck === undefined || (c.deckId ?? null) === deck)
    .sort((a, b) => a.due - b.due || a.front.localeCompare(b.front));
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? inDeck.filter(
        (c) =>
          c.front.toLowerCase().includes(needle) ||
          c.back.toLowerCase().includes(needle),
      )
    : inDeck;
  const canGenerate = notes.some((n) => n.body.trim());
  const dialogDeck = typeof deck === "string" ? deck : null;
  return (
    <>
      <button
        className="button quiet back-link"
        onClick={() => show({ kind: "decks" })}
      >
        <ArrowLeft size={16} />
        Decks
      </button>
      <div className="page-heading">
        <div>
          <h1>{name}</h1>
          <p className="muted">{queueLine(q, now)}</p>
        </div>
        <div className="button-row">
          {q.due.length > 0 ? (
            <button
              className="button primary"
              onClick={() => show({ kind: "session", deck, back: "deck" })}
            >
              Review {q.due.length} {q.due.length === 1 ? "card" : "cards"}
            </button>
          ) : null}
          <button
            className={"button " + (q.due.length ? "secondary" : "primary")}
            onClick={() => setOpen({ kind: "new" })}
          >
            <Plus size={16} />
            New card
          </button>
          <MenuButton
            label="Deck actions"
            items={[
              ...(canGenerate
                ? [
                    {
                      label: "Make cards from pages",
                      icon: <Sparkles size={16} />,
                      run: () => show({ kind: "generate", deck, back: "deck" }),
                    },
                  ]
                : []),
              {
                label: "Import cards…",
                icon: <FileUp size={16} />,
                run: () => setOpen({ kind: "import" }),
              },
              ...(inDeck.length
                ? [
                    {
                      label: "Export this deck (CSV)",
                      icon: <Download size={16} />,
                      run: () =>
                        void run(
                          () =>
                            download(
                              `${name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "cards"}.csv`,
                              cardsCsv(inDeck),
                              "text/csv",
                            ),
                          "Deck exported.",
                        ),
                    },
                  ]
                : []),
              ...(own
                ? [
                    {
                      label: "Rename deck",
                      icon: <TextCursorInput size={16} />,
                      run: () => setOpen({ kind: "rename" }),
                    },
                    {
                      label: "Delete deck…",
                      icon: <Trash2 size={16} />,
                      run: () => setOpen({ kind: "delete" }),
                      danger: true,
                    },
                  ]
                : []),
            ]}
          />
        </div>
      </div>
      <section className="panel card-list-panel" aria-label="Cards">
        {inDeck.length > 8 && (
          <label className="card-search">
            <Search size={16} aria-hidden />
            <input
              type="search"
              placeholder="Search these cards"
              aria-label="Search these cards"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(PAGE);
              }}
            />
          </label>
        )}
        {shown.length ? (
          <ul className="card-list">
            {shown.slice(0, limit).map((c) => (
              <li key={c.id} className="card-row">
                <button
                  className="card-open"
                  onClick={() => setOpen({ kind: "edit", card: c })}
                  aria-label={`Edit ${c.front}`}
                >
                  <span className="card-front">{c.front}</span>
                  <span className="card-back">{c.back}</span>
                </button>
                <span
                  className={
                    "card-due" +
                    (c.reviews === 0
                      ? " is-new"
                      : c.due <= now
                        ? " is-due"
                        : "")
                  }
                >
                  {dueLabel(c, now)}
                </span>
                <MenuButton
                  label={`Actions for ${c.front}`}
                  items={[
                    {
                      label: "Edit",
                      icon: <Pencil size={16} />,
                      run: () => setOpen({ kind: "edit", card: c }),
                    },
                    {
                      label: "Move to deck…",
                      icon: <ArrowRightLeft size={16} />,
                      run: () => setOpen({ kind: "move", card: c }),
                    },
                    ...(c.reviews
                      ? [
                          {
                            label: "Start over as new",
                            icon: <RotateCcw size={16} />,
                            run: () =>
                              void run(
                                () => resetCard(c.id),
                                "Card starts over.",
                              ),
                          },
                        ]
                      : []),
                    {
                      label: "Archive",
                      icon: <ArchiveIcon size={16} />,
                      run: () =>
                        void run(
                          () =>
                            db.cards.update(c.id, { archivedAt: Date.now() }),
                          "Card archived.",
                        ),
                    },
                    {
                      label: "Delete",
                      icon: <Trash2 size={16} />,
                      danger: true,
                      run: () => {
                        if (confirm("Delete this card?"))
                          void run(
                            () => db.cards.delete(c.id),
                            "Card deleted.",
                          );
                      },
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted card-list-empty">
            {needle
              ? "No cards match."
              : "No cards in this deck yet. Add one, or make some from your pages."}
          </p>
        )}
        {shown.length > limit && (
          <button
            className="button quiet show-more"
            onClick={() => setLimit(limit + PAGE)}
          >
            Show {Math.min(PAGE, shown.length - limit)} more of{" "}
            {shown.length - limit}
          </button>
        )}
      </section>
      {open?.kind === "new" && (
        <CardDialog deckId={dialogDeck} onClose={() => setOpen(null)} />
      )}
      {open?.kind === "edit" && (
        <CardDialog card={open.card} onClose={() => setOpen(null)} />
      )}
      {open?.kind === "move" && (
        <MoveDialog cards={[open.card]} onClose={() => setOpen(null)} />
      )}
      {open?.kind === "import" && (
        <ImportDialog deckId={dialogDeck} onClose={() => setOpen(null)} />
      )}
      {open?.kind === "rename" && own && (
        <DeckNameDialog deck={own} onClose={() => setOpen(null)} />
      )}
      {open?.kind === "delete" && own && (
        <DeleteDeckDialog
          deck={own}
          count={inDeck.length}
          onClose={() => setOpen(null)}
          onDone={() => show({ kind: "decks" })}
        />
      )}
    </>
  );
}
