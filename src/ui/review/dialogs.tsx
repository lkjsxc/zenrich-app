// Review's dialogs: write or edit a card, name a deck, delete a deck, move
// cards and import a card file. Each is short; anything long-running (making
// cards with AI) stays in the tile so a page beside it stays visible.
import { useState } from "react";
import { useApp } from "../context";
import {
  addCards,
  createDeck,
  deleteDeck,
  moveCards,
  renameDeck,
  updateCard,
} from "../../core/review";
import { parseCardsCsv } from "../../core/card-csv";
import type { Card, CardDraft, Deck } from "../../core/schema";
import { Dialog, Field, useDialogAction } from "../shared";
import { SEND_KEY, submitOnSendKey } from "../send-key";

/** A deck select: every deck and "No deck". Values: deck id or "". */
export function DeckSelect({
  name = "deck",
  value,
  onChange,
  decks,
}: {
  name?: string;
  value: string;
  onChange?: (value: string) => void;
  decks: readonly Deck[];
}) {
  return (
    <select
      name={name}
      defaultValue={onChange ? undefined : value}
      value={onChange ? value : undefined}
      onChange={onChange && ((e) => onChange(e.target.value))}
    >
      <option value="">No deck</option>
      {decks.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </select>
  );
}

/** New card (with a deck to start in) or edit one, keeping its schedule. */
export function CardDialog({
  card,
  deckId,
  onClose,
}: {
  card?: Card;
  deckId?: string | null;
  onClose: () => void;
}) {
  const { decks } = useApp();
  const { run, error } = useDialogAction();
  return (
    <Dialog
      title={card ? "Edit card" : "New card"}
      error={error}
      onClose={onClose}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const fields = {
            front: String(f.get("front")).trim(),
            back: String(f.get("back")).trim(),
            course: String(f.get("course")).trim(),
          };
          const deck = (f.get("deck") as string | null) || null;
          if (
            await run(
              () =>
                card
                  ? updateCard(card.id, { ...fields, deckId: deck })
                  : addCards([fields], deck ?? undefined),
              card ? "Card saved." : "Card added.",
            )
          )
            onClose();
        }}
      >
        <Field label="Question">
          <textarea
            name="front"
            required
            maxLength={5000}
            rows={3}
            autoFocus
            defaultValue={card?.front}
            onKeyDown={submitOnSendKey}
            placeholder="What would you like to be able to explain?"
          />
        </Field>
        <Field label="Answer">
          <textarea
            name="back"
            required
            maxLength={10000}
            rows={4}
            defaultValue={card?.back}
            onKeyDown={submitOnSendKey}
          />
        </Field>
        <div className="form-pair">
          <Field label="Deck">
            <DeckSelect
              value={(card ? card.deckId : deckId) ?? ""}
              decks={decks}
            />
          </Field>
          <Field label="Course (optional)">
            <input name="course" maxLength={200} defaultValue={card?.course} />
          </Field>
        </div>
        {card && card.reviews > 0 && (
          <p className="footnote">Editing keeps this card's schedule.</p>
        )}
        <div className="dialog-actions">
          <button type="button" className="button quiet" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" title={SEND_KEY}>
            {card ? "Save card" : "Add card"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Create a deck (then `onDone` with it) or rename one. */
export function DeckNameDialog({
  deck,
  onClose,
  onDone,
}: {
  deck?: Deck;
  onClose: () => void;
  onDone?: (deck: Deck) => void;
}) {
  const { run, error } = useDialogAction();
  return (
    <Dialog
      title={deck ? "Rename deck" : "New deck"}
      error={error}
      onClose={onClose}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get("name"));
          let saved: Deck | undefined;
          if (
            await run(
              async () => {
                saved = deck
                  ? await renameDeck(deck.id, name)
                  : await createDeck(name);
              },
              deck ? "Deck renamed." : "Deck created.",
            )
          ) {
            onClose();
            if (saved) onDone?.(saved);
          }
        }}
      >
        <Field label="Deck name" hint="For example, a course or a topic.">
          <input
            name="name"
            required
            maxLength={200}
            autoFocus
            defaultValue={deck?.name}
          />
        </Field>
        <div className="dialog-actions">
          <button type="button" className="button quiet" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary">
            {deck ? "Rename" : "Create deck"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function DeleteDeckDialog({
  deck,
  count,
  onClose,
  onDone,
}: {
  deck: Deck;
  count: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const { run, error } = useDialogAction();
  const [cards, setCards] = useState<"unfile" | "delete">("unfile");
  const n = `${count} ${count === 1 ? "card" : "cards"}`;
  return (
    <Dialog title={`Delete “${deck.name}”?`} error={error} onClose={onClose}>
      {count > 0 ? (
        <fieldset className="choice-list">
          <legend>Its {n}</legend>
          <label>
            <input
              type="radio"
              name="cards"
              checked={cards === "unfile"}
              onChange={() => setCards("unfile")}
            />
            <span>
              Keep them, with no deck
              <small>Their review schedule stays.</small>
            </span>
          </label>
          <label>
            <input
              type="radio"
              name="cards"
              checked={cards === "delete"}
              onChange={() => setCards("delete")}
            />
            <span>
              Delete them too
              <small>This cannot be undone.</small>
            </span>
          </label>
        </fieldset>
      ) : (
        <p className="muted">The deck is empty.</p>
      )}
      <div className="dialog-actions">
        <button type="button" className="button quiet" onClick={onClose}>
          Cancel
        </button>
        <button
          className="button danger-solid"
          onClick={async () => {
            if (
              await run(
                () => deleteDeck(deck.id, { cards }),
                cards === "delete" && count
                  ? `Deck and ${n} deleted.`
                  : "Deck deleted.",
              )
            ) {
              onClose();
              onDone();
            }
          }}
        >
          {cards === "delete" && count ? `Delete deck and ${n}` : "Delete deck"}
        </button>
      </div>
    </Dialog>
  );
}

export function MoveDialog({
  cards,
  onClose,
}: {
  cards: readonly Card[];
  onClose: () => void;
}) {
  const { decks } = useApp();
  const { run, error } = useDialogAction();
  const [target, setTarget] = useState(cards[0]?.deckId ?? "");
  return (
    <Dialog
      title={cards.length === 1 ? "Move card" : `Move ${cards.length} cards`}
      error={error}
      onClose={onClose}
    >
      <Field label="To deck">
        <DeckSelect value={target} onChange={setTarget} decks={decks} />
      </Field>
      <div className="dialog-actions">
        <button type="button" className="button quiet" onClick={onClose}>
          Cancel
        </button>
        <button
          className="button primary"
          onClick={async () => {
            if (
              await run(
                () =>
                  moveCards(
                    cards.map((c) => c.id),
                    target || null,
                  ),
                "Moved.",
              )
            )
              onClose();
          }}
        >
          Move
        </button>
      </div>
    </Dialog>
  );
}

/** Read a CSV or Anki text file, then add its cards to a chosen deck. */
export function ImportDialog({
  deckId,
  onClose,
}: {
  deckId?: string | null;
  onClose: () => void;
}) {
  const { decks } = useApp();
  const { run, error } = useDialogAction();
  const [file, setFile] = useState<{
    name: string;
    cards: CardDraft[];
    skipped: number;
  } | null>(null);
  const [readError, setReadError] = useState("");
  const [target, setTarget] = useState(deckId ?? "");
  const found = file?.cards.length ?? 0;
  return (
    <Dialog title="Import cards" error={error || readError} onClose={onClose}>
      <Field
        label="Card file"
        hint="CSV or Anki text export: question, answer, then an optional course. Schedules are not imported."
      >
        <input
          type="file"
          accept=".csv,.txt,.tsv,text/csv,text/plain"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            setFile(null);
            setReadError("");
            if (!f) return;
            try {
              const parsed = parseCardsCsv(await f.text());
              setFile({ name: f.name, ...parsed });
            } catch (err) {
              setReadError(
                err instanceof Error ? err.message : "This file can't be read.",
              );
            }
          }}
        />
      </Field>
      {file && (
        <p className="import-summary" role="status">
          {found
            ? `${found} ${found === 1 ? "card" : "cards"} found`
            : "No cards found"}
          {file.skipped > 0 &&
            ` · ${file.skipped} ${file.skipped === 1 ? "row" : "rows"} skipped (empty or too long)`}
        </p>
      )}
      <Field label="Add to deck">
        <DeckSelect value={target} onChange={setTarget} decks={decks} />
      </Field>
      <div className="dialog-actions">
        <button type="button" className="button quiet" onClick={onClose}>
          Cancel
        </button>
        <button
          className="button primary"
          disabled={!found}
          onClick={async () => {
            if (
              file &&
              (await run(
                () => addCards(file.cards, target || undefined),
                `${found} ${found === 1 ? "card" : "cards"} imported.`,
              ))
            )
              onClose();
          }}
        >
          {found
            ? `Import ${found} ${found === 1 ? "card" : "cards"}`
            : "Import"}
        </button>
      </div>
    </Dialog>
  );
}
