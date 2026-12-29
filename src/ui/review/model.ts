// Review's own state: which view is open and any generated cards not yet
// added. It lives outside React so switching tabs or tiles keeps both.
import { useSyncExternalStore } from "react";
import type { Card, CardDraft, Deck } from "../../core/schema";

/** undefined: every deck; null: cards in no deck; else a deck id. */
export type DeckKey = string | null | undefined;
export type View =
  | { kind: "decks" }
  | { kind: "deck"; deck: DeckKey }
  | { kind: "session"; deck: DeckKey; back: "decks" | "deck" }
  | {
      kind: "generate";
      deck: DeckKey;
      back: "decks" | "deck" | Origin;
      /** Pages chosen on arrival; show() adds a new id, so each opening
       * starts with a fresh choice and a return to it keeps the choice. */
      pages?: string[];
      seed?: number;
    };
/** Where "Make cards" was pressed: a Library page or Lectures. */
export type Origin = { place: "library" | "lectures"; page: string };
export type Draft = CardDraft & { key: string; keep: boolean };

let view: View = { kind: "decks" };
let drafts: Draft[] = [];
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useView() {
  return useSyncExternalStore(subscribe, () => view);
}
let seeds = 0;
export function show(next: View) {
  view = next.kind === "generate" ? { ...next, seed: ++seeds } : next;
  changed();
}
/** Open the card maker with these pages already chosen. */
export function makeCardsFrom(origin: Origin, pages = [origin.page]) {
  show({
    kind: "generate",
    deck: undefined,
    back: origin,
    pages,
  });
}
export function useDrafts() {
  return useSyncExternalStore(subscribe, () => drafts);
}
export function setDrafts(next: Draft[] | ((now: Draft[]) => Draft[])) {
  drafts = typeof next === "function" ? next(drafts) : next;
  changed();
}

export function deckName(key: DeckKey, decks: readonly Deck[]) {
  if (key === undefined) return "All cards";
  if (key === null) return "Unfiled cards";
  return decks.find((d) => d.id === key)?.name ?? "Deck";
}

/** "10 min", "3 h", "4 days", "2 months", "1.5 years". */
export function span(ms: number) {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.round(h / 24);
  if (d < 31) return d === 1 ? "1 day" : `${d} days`;
  const mo = Math.round(d / 30.4);
  if (mo < 12) return mo === 1 ? "1 month" : `${mo} months`;
  const y = Math.round((d / 365) * 10) / 10;
  return y === 1 ? "1 year" : `${y} years`;
}

/** A card's state in a list: New, Due now or "In 4 days". */
export function dueLabel(card: Card, now = Date.now()) {
  if (card.reviews === 0) return "New";
  return card.due <= now ? "Due now" : `In ${span(card.due - now)}`;
}

/** "5 due · 2 new · 40 cards", or when nothing is due, the next time. */
export function queueLine(
  q: { due: Card[]; total: number; newCount: number; nextDue?: number },
  now = Date.now(),
) {
  const cards = `${q.total} ${q.total === 1 ? "card" : "cards"}`;
  if (q.due.length) {
    const due = q.due.length - q.newCount;
    return [due && `${due} due`, q.newCount && `${q.newCount} new`, cards]
      .filter(Boolean)
      .join(" · ");
  }
  if (q.nextDue !== undefined)
    return `${cards} · next in ${span(q.nextDue - now)}`;
  return cards;
}

export const retentionOf = (s: { review?: { retention?: number } }) =>
  s.review?.retention ?? 0.9;
