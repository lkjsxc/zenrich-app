import { db } from "./db";
import {
  cardDraftSchema,
  cardSchema,
  maxCards,
  maxDecks,
  type Card,
  type CardDraft,
  type Deck,
} from "./schema";
import { reviewCard, type Grade } from "./scheduling";
export { grades, reviewCard, type Grade } from "./scheduling";
export type { CardDraft } from "./schema";

/** Omit deckId for all active cards. null selects unfiled cards. */
export function reviewQueue(
  cards: readonly Card[],
  deckId?: string | null,
  now = Date.now(),
) {
  const due: Card[] = [];
  let total = 0;
  let nextDue: number | undefined;
  for (const card of cards) {
    if (
      card.archivedAt !== undefined ||
      (deckId !== undefined && (card.deckId ?? null) !== deckId)
    )
      continue;
    total++;
    if (card.due <= now) due.push(card);
    else if (nextDue === undefined || card.due < nextDue) nextDue = card.due;
  }
  due.sort((a, b) => a.due - b.due || a.id.localeCompare(b.id));
  return {
    due,
    total,
    newCount: due.filter((card) => !card.reviews).length,
    nextDue,
  };
}

async function checkedName(name: string, exceptId?: string) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 200)
    throw new Error("Deck names must have 1 to 200 characters.");
  if (
    await db.decks
      .filter(
        (deck) =>
          deck.id !== exceptId &&
          deck.name.toLowerCase() === trimmed.toLowerCase(),
      )
      .first()
  )
    throw new Error("A deck with this name already exists.");
  return trimmed;
}

export function createDeck(name: string): Promise<Deck> {
  return db.transaction("rw", db.decks, async () => {
    if ((await db.decks.count()) >= maxDecks)
      throw new Error("Workspace deck limit exceeded.");
    const deck = {
      id: crypto.randomUUID(),
      name: await checkedName(name),
      createdAt: Date.now(),
    };
    await db.decks.add(deck);
    return deck;
  });
}

async function getDeck(id: string) {
  const deck = await db.decks.get(id);
  if (!deck) throw new Error("Deck no longer exists.");
  return deck;
}

export function renameDeck(id: string, name: string): Promise<Deck> {
  return db.transaction("rw", db.decks, async () => {
    const deck = await getDeck(id);
    deck.name = await checkedName(name, id);
    await db.decks.put(deck);
    return deck;
  });
}

export function deleteDeck(
  id: string,
  options: { cards: "delete" | "unfile" },
) {
  return db.transaction("rw", [db.decks, db.cards], async () => {
    await getDeck(id);
    const cards = db.cards.where("deckId").equals(id);
    if (options.cards === "delete") await cards.delete();
    else await cards.modify({ deckId: undefined });
    await db.decks.delete(id);
  });
}

export function moveCards(ids: readonly string[], deckId: string | null) {
  return db.transaction("rw", [db.decks, db.cards], async () => {
    if (deckId !== null) await getDeck(deckId);
    return db.cards
      .where("id")
      .anyOf([...ids])
      .modify({ deckId: deckId ?? undefined });
  });
}

type Edits = Partial<Pick<Card, "front" | "back" | "course">> & {
  deckId?: string | null;
};
export function updateCard(id: string, edits: Edits): Promise<Card> {
  return db.transaction("rw", [db.decks, db.cards], async () => {
    const card = await db.cards.get(id);
    if (!card) throw new Error("Card no longer exists.");
    if (edits.deckId != null) await getDeck(edits.deckId);
    const draft = cardDraftSchema.parse({ ...card, ...edits });
    const deckId =
      edits.deckId === undefined ? card.deckId : (edits.deckId ?? undefined);
    const updated = cardSchema.parse({ ...card, ...draft, deckId });
    await db.cards.put(updated);
    return updated;
  });
}

/** Validate the whole batch before writing, including drafts edited after generation. */
export async function addCards(
  drafts: readonly CardDraft[],
  deckId?: string,
): Promise<Card[]> {
  const due = Date.now();
  const cards = cardDraftSchema
    .array()
    .min(1)
    .max(maxCards)
    .parse(drafts)
    .map((draft) => ({
      ...draft,
      id: crypto.randomUUID(),
      deckId,
      course: draft.course ?? "",
      due,
      interval: 0,
      reviews: 0,
    }));
  return db.transaction("rw", [db.cards, db.decks], async () => {
    if (deckId !== undefined) await getDeck(deckId);
    if ((await db.cards.count()) + cards.length > maxCards)
      throw new Error("Workspace backup limit of 20,000 cards exceeded.");
    await db.cards.bulkAdd(cards);
    return cards;
  });
}

// Parse into schema order before comparing snapshots from different tabs.
function matches(current: Card | undefined, snapshot: Card) {
  return (
    !!current &&
    JSON.stringify(cardSchema.parse(current)) ===
      JSON.stringify(cardSchema.parse(snapshot))
  );
}

export async function gradeCard(
  card: Card,
  grade: Grade,
  now = Date.now(),
  retention = 0.9,
): Promise<Card> {
  return db.transaction("rw", db.cards, async () => {
    const current = await db.cards.get(card.id);
    if (
      !current ||
      current.archivedAt !== undefined ||
      current.due > now ||
      !matches(current, card)
    )
      throw new Error("Card changed or is no longer due.");
    const next = reviewCard(current, grade, now, retention);
    await db.cards.put(next);
    return next;
  });
}

export function undoGrade(prev: Card, next: Card): Promise<boolean> {
  return db.transaction("rw", db.cards, async () => {
    if (
      prev.id !== next.id ||
      next.reviews !== prev.reviews + 1 ||
      !matches(await db.cards.get(next.id), next)
    )
      return false;
    await db.cards.update(prev.id, {
      due: prev.due,
      interval: prev.interval,
      reviews: prev.reviews,
      fsrs: prev.fsrs,
    });
    return true;
  });
}

export async function resetCard(id: string) {
  if (
    !(await db.cards.update(id, {
      due: Date.now(),
      interval: 0,
      reviews: 0,
      fsrs: undefined,
    }))
  )
    throw new Error("Card no longer exists.");
}
