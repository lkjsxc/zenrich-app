import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db, newNote, resetWorkspaceData } from "../src/core/db";
import { createWorkspaceArchive, importWorkspace } from "../src/core/portable";
import {
  addCards,
  createDeck,
  deleteDeck,
  grades,
  gradeCard,
  moveCards,
  renameDeck,
  resetCard,
  reviewCard,
  reviewQueue,
  undoGrade,
  updateCard,
} from "../src/core/review";
import { testLocks } from "./helpers/locks";

const draft = { front: "Why?", back: "Because." };
const legacy = {
  id: "a",
  ...draft,
  course: "Science",
  due: 1000,
  interval: 4,
  reviews: 2,
};
beforeEach(async () => {
  await db.delete();
  await db.open();
});
afterEach(() => vi.unstubAllGlobals());

it("adds the deck index without rewriting existing review or Library records", async () => {
  await db.delete();
  const previous = new Dexie(db.name);
  previous
    .version(5)
    .stores({ cards: "id,due,course", notes: "id,updatedAt,course,kind" });
  const original = newNote({ body: "Saved" });
  try {
    await previous.table("cards").add(legacy);
    await previous.table("notes").add(original);
  } finally {
    previous.close();
  }
  await db.open();
  expect(await db.cards.get(legacy.id)).toEqual(legacy);
  expect(await db.notes.get(original.id)).toEqual(original);
  const deck = await createDeck("New");
  await moveCards([legacy.id], deck.id);
  expect(await db.cards.where("deckId").equals(deck.id).first()).toEqual({
    ...legacy,
    deckId: deck.id,
  });
});

it("orders due cards by time, counts new cards and excludes archived work in every deck", () => {
  const earlier = {
    ...legacy,
    id: "b",
    deckId: "deck",
    due: 900,
    reviews: 0,
    interval: 0,
  };
  const later = { ...legacy, id: "c", deckId: "deck", due: 1100 };
  const cards = [
    legacy,
    later,
    earlier,
    { ...earlier, id: "d", archivedAt: 1 },
  ];
  expect(reviewQueue(cards, undefined, 1000)).toEqual({
    due: [earlier, legacy],
    total: 3,
    newCount: 1,
    nextDue: 1100,
  });
  expect(reviewQueue(cards, "deck", 1000)).toEqual({
    due: [earlier],
    total: 2,
    newCount: 1,
    nextDue: 1100,
  });
  expect(reviewQueue(cards, null, 1000)).toEqual({
    due: [legacy],
    total: 1,
    newCount: 0,
    nextDue: undefined,
  });
});

it("keeps existing due dates until graded, then uses FSRS memory across reviews and lapses", async () => {
  await db.cards.add(legacy);
  await expect(gradeCard(legacy, "good", 999)).rejects.toThrow(/due/);
  expect(await db.cards.get("a")).toEqual(legacy);
  const previews = grades.map((g) => reviewCard(legacy, g, 1000));
  expect(previews.map((p) => p.due)).toEqual(
    [...new Set(previews.map((p) => p.due))].sort((a, b) => a - b),
  );
  const learned = await gradeCard(legacy, "good", 1000);
  expect(learned).toEqual(previews[2]);
  expect(learned).toMatchObject({
    reviews: 3,
    fsrs: { state: 2, lastReview: 1000, lapses: 0 },
  });
  expect(learned.fsrs!.stability).toBeGreaterThan(legacy.interval);
  const lapsed = await gradeCard(learned, "again", learned.due);
  expect(lapsed).toMatchObject({
    due: learned.due + 600000,
    interval: 0,
    reviews: 4,
    fsrs: { state: 3, lapses: 1 },
  });
  const relearned = await gradeCard(lapsed, "good", lapsed.due);
  expect(relearned.fsrs).toMatchObject({
    state: 2,
    lapses: 1,
    lastReview: lapsed.due,
  });
  expect(relearned.interval).toBeGreaterThan(0);
  const mature = reviewCard({ ...legacy, interval: 3650 }, "easy", 1000);
  expect(mature.due).toBe(1000 + 3650 * 86400000);
  expect(mature.interval).toBe(3650);
});

it("previews retention changes and commits exactly once across concurrent graders", async () => {
  const [card] = await addCards([draft]);
  const preview = reviewCard(card, "easy", card.due, 0.97);
  expect(preview.due).toBeLessThan(reviewCard(card, "easy", card.due, 0.7).due);
  expect(() => reviewCard(card, "good", card.due, 0.98)).toThrow(/Retention/);
  const attempts = await Promise.allSettled([
    gradeCard(card, "easy", card.due, 0.97),
    gradeCard(card, "easy", card.due, 0.97),
  ]);
  expect(attempts.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  expect(await db.cards.get(card.id)).toEqual(preview);
  expect(await undoGrade(card, preview)).toBe(true);
  expect(await db.cards.get(card.id)).toEqual(card);
  expect(await undoGrade(card, preview)).toBe(false);
  const next = await gradeCard(card, "again", card.due);
  expect(next.fsrs?.state).toBe(1);
  const edited = await updateCard(card.id, { front: "Revised" });
  expect(edited.fsrs).toEqual(next.fsrs);
  expect(await undoGrade(card, next)).toBe(false);
  await expect(gradeCard(next, "easy", next.due)).rejects.toThrow(/changed/);
  await resetCard(card.id);
  const reset = await db.cards.get(card.id);
  expect(reset).toMatchObject({ front: "Revised", reviews: 0, interval: 0 });
  expect(reset?.fsrs).toBeUndefined();
});

it("validates entire batches, enforces unique names and moves, unfiles or deletes archived cards too", async () => {
  await expect(createDeck("  ")).rejects.toThrow(/name/);
  const deck = await createDeck(" Test ");
  expect(deck.name).toBe("Test");
  await expect(createDeck("TEST")).rejects.toThrow(/already/);
  const other = await createDeck("Other");
  await expect(renameDeck(other.id, "test")).rejects.toThrow(/already/);
  expect((await renameDeck(deck.id, "Renamed")).name).toBe("Renamed");
  await expect(
    addCards([draft, { ...draft, front: " " }], deck.id),
  ).rejects.toThrow();
  await expect(addCards([draft], "missing")).rejects.toThrow();
  expect(await db.cards.count()).toBe(0);
  const [first, second] = await addCards([draft, draft], deck.id);
  await expect(updateCard(first.id, { back: " " })).rejects.toThrow();
  await db.cards.update(first.id, { archivedAt: 1 });
  await moveCards([second.id], other.id);
  await deleteDeck(deck.id, { cards: "unfile" });
  expect((await db.cards.get(first.id))?.deckId).toBeUndefined();
  expect((await db.cards.get(second.id))?.deckId).toBe(other.id);
  await moveCards([first.id], other.id);
  await deleteDeck(other.id, { cards: "delete" });
  expect(await db.cards.count()).toBe(0);
});

it("restores a graded card into new deck and note IDs with intact scheduling, then erases both copies", async () => {
  vi.stubGlobal("navigator", { locks: testLocks() });
  const note = newNote({ title: "Source", body: "Because." });
  await db.notes.add(note);
  const deck = await createDeck("Deck");
  const [card] = await addCards(
    [
      {
        ...draft,
        citation: { title: note.title, noteId: note.id, quote: note.body },
      },
    ],
    deck.id,
  );
  const graded = await gradeCard(card, "good", card.due);
  const backup = await createWorkspaceArchive();
  await importWorkspace(
    new File([backup.buffer as ArrayBuffer], "backup.zenrich"),
  );
  const restored = (await db.cards.toArray()).find((c) => c.id !== card.id)!;
  const restoredNote = (await db.notes.toArray()).find(
    (n) => n.id !== note.id,
  )!;
  const restoredDeck = (await db.decks.toArray()).find(
    (d) => d.id !== deck.id,
  )!;
  expect(restoredDeck.name).toBe("Deck (2)");
  expect(restored).toEqual({
    ...graded,
    id: restored.id,
    deckId: restoredDeck.id,
    citation: { ...graded.citation, noteId: restoredNote.id },
  });
  expect(await db.cards.get(card.id)).toEqual(graded);
  await resetWorkspaceData();
  expect(await db.decks.count()).toBe(0);
  expect(await db.cards.count()).toBe(0);
});

it("imports older cards unfiled and never binds a broken backup to a local deck", async () => {
  const backup = {
    format: "zenrich",
    version: 2,
    exportedAt: "2026-12-16",
    notes: [],
    tasks: [],
    cards: [legacy],
  };
  await importWorkspace(new File([JSON.stringify(backup)], "old.json"));
  expect(
    reviewQueue(await db.cards.toArray(), null, 1000).due[0],
  ).toMatchObject({ ...legacy, id: expect.any(String) });
  const deck = await createDeck("Local");
  const broken = {
    ...backup,
    version: 3,
    notes: [newNote()],
    cards: [{ ...legacy, deckId: deck.id }],
  };
  await expect(
    importWorkspace(new File([JSON.stringify(broken)], "bad.json")),
  ).rejects.toThrow(/Missing deck/);
  expect(await db.notes.count()).toBe(0);
  expect(await db.cards.count()).toBe(1);
});

it("does not count a ten-minute step across UTC midnight as a day", async () => {
  const intervals = [];
  for (const start of ["2026-12-23T12:00:00Z", "2026-12-23T23:55:00Z"]) {
    const [card] = await addCards([draft]);
    const t = Date.parse(start);
    await db.cards.update(card.id, { due: t });
    const first = await gradeCard({ ...card, due: t }, "again", t);
    expect(first.due).toBe(t + 600_000);
    intervals.push((await gradeCard(first, "good", first.due)).interval);
  }
  expect(intervals[1]).toBe(intervals[0]);
});
