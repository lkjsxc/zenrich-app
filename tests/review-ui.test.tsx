// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useLiveQuery } from "dexie-react-hooks";
import { defaultSettings, type Card } from "../src/core/schema";
import { AppContext, type AppContextType } from "../src/ui/context";
import { db, newNote } from "../src/core/db";
import { generate } from "../src/ai/providers";
import { Review } from "../src/modules/Review";
import { makeCardsFrom, setDrafts, show } from "../src/ui/review/model";

vi.mock("../src/ai/providers", async (original) => ({
  ...(await original<typeof import("../src/ai/providers")>()),
  generate: vi.fn(),
}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const settings = {
  ...defaultSettings,
  provider: {
    protocol: "openai" as const,
    baseUrl: "https://example.org/v1",
    model: "study-model",
    maxTokens: 1200,
    contextChars: 16000,
    instruction: "",
  },
};
const page = newNote({
  id: "n1",
  title: "Fieldwork ethics",
  body: "Informed consent is an ongoing conversation, not a single signature.",
  course: "Anthropology",
});
let root: Root, host: HTMLElement, toasts: string[];
let opened: (string | null)[], went: string[];

function Harness() {
  const cards =
    useLiveQuery(() => db.cards.toArray())?.filter(
      (c) => c.archivedAt === undefined,
    ) ?? [];
  const decks = useLiveQuery(() => db.decks.orderBy("name").toArray()) ?? [];
  const value: AppContextType = {
    notes: [page],
    tasks: [],
    cards,
    decks,
    settings,
    route: "review",
    query: "",
    setQuery() {},
    noteId: null,
    openNote() {},
    openInLibrary: (id) => opened.push(id),
    go: (r) => went.push(r),
    notify: (t) => toasts.push(t),
    run: async (fn, success) => {
      try {
        await fn();
        if (success) toasts.push(success);
        return true;
      } catch (e) {
        toasts.push((e as Error).message);
        return false;
      }
    },
  };
  return (
    <AppContext.Provider value={value}>
      <Review />
    </AppContext.Provider>
  );
}
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
  });
const button = (label: string | RegExp, scope: ParentNode = host) =>
  [...scope.querySelectorAll("button")].find((b) => {
    const name = b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "";
    return typeof label === "string" ? name === label : label.test(name);
  }) as HTMLButtonElement | undefined;
const click = async (el: Element | undefined | null) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const key = async (k: string, opts: KeyboardEventInit = {}) => {
  const el = host.querySelector(".review-session")!;
  await act(async () => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: k, bubbles: true, ...opts }),
    );
  });
  await settle();
};
const card = (over: Partial<Card>): Card => ({
  id: crypto.randomUUID(),
  front: "Question",
  back: "Answer",
  course: "",
  due: Date.now() - 1000,
  interval: 0,
  reviews: 0,
  ...over,
});

beforeEach(async () => {
  localStorage.clear();
  vi.mocked(generate).mockReset();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  await db.delete();
  await db.open();
  show({ kind: "decks" });
  setDrafts([]);
  toasts = [];
  opened = [];
  went = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const render = async () => {
  await act(async () => root.render(<Harness />));
  await settle();
};

it("lists decks with what is due and cards in no deck", async () => {
  await db.decks.add({ id: "d1", name: "Anthropology", createdAt: 1 });
  await db.cards.bulkAdd([
    card({ deckId: "d1", reviews: 2, interval: 2 }),
    card({ deckId: "d1" }),
    card({ deckId: "d1", due: Date.now() + 3 * 86_400_000, reviews: 1 }),
    card({}),
  ]);
  await render();
  const rows = [...host.querySelectorAll(".deck-row")].map((r) =>
    r.textContent?.replace(/\s+/g, " "),
  );
  expect(rows[0]).toContain("Anthropology1 due · 1 new · 3 cards");
  expect(rows[1]).toContain("No deck");
  expect(button("Review 3 cards")).toBeTruthy();
});

it("reviews with keys: Space shows the answer, 3 grades Good, Ctrl+Z undoes", async () => {
  await db.cards.add(
    card({
      id: "c1",
      front: "What is ongoing?",
      back: "Consent",
      citation: {
        noteId: "n1",
        title: "Fieldwork ethics",
        quote: "Informed consent",
      },
    }),
  );
  await render();
  await click(button("Review 1 card"));
  expect(host.querySelector(".review-question")?.textContent).toBe(
    "What is ongoing?",
  );
  expect(host.querySelector(".review-answer")).toBeNull();
  await key(" ");
  expect(host.querySelector(".review-answer")?.textContent).toBe("Consent");
  // Each grade shows when the card would come back.
  expect(button(/^Again/)?.textContent).toBe("Again10 min");
  await click(button(/Fieldwork ethics/));
  expect(opened).toEqual(["n1"]);
  await key("3");
  const graded = (await db.cards.get("c1"))!;
  expect(graded.reviews).toBe(1);
  expect(graded.due).toBeGreaterThan(Date.now());
  expect(host.textContent).toContain("Done for now");
  expect(host.textContent).toContain("1 done · 0 left");
  await key("z", { ctrlKey: true });
  const back = (await db.cards.get("c1"))!;
  expect(back.reviews).toBe(0);
  expect(back.due).toBeLessThanOrEqual(Date.now());
  expect(toasts).toContain("Grade undone.");
  expect(host.querySelector(".review-answer")?.textContent).toBe("Consent");
});

it("makes cards from a page, keeps the ticked ones and adds them to a deck", async () => {
  await db.decks.add({ id: "d1", name: "Anthropology", createdAt: 1 });
  vi.mocked(generate).mockResolvedValue(
    JSON.stringify({
      cards: [
        {
          front: "Is consent once?",
          back: "No, ongoing.",
          source: "S1",
          quote: "Informed consent is an ongoing conversation",
        },
        {
          front: "Signature enough?",
          back: "No.",
          source: "S1",
          quote: "not a single signature",
        },
      ],
    }),
  );
  await render();
  await click(button(/Make cards/));
  const send = button("Make cards", host.querySelector(".generate-panel")!)!;
  expect(send.disabled).toBe(true);
  await click(host.querySelector(".source-row input"));
  expect(host.querySelector(".request-text")?.textContent).toContain(
    "Informed consent is an ongoing conversation",
  );
  await click(send);
  await settle();
  expect(generate).toHaveBeenCalledOnce();
  const drafts = host.querySelectorAll(".draft");
  expect(drafts).toHaveLength(2);
  await click(drafts[1].querySelector('input[type="checkbox"]'));
  // The deck named after the page's course is chosen.
  expect(
    (host.querySelector(".drafts-footer select") as HTMLSelectElement).value,
  ).toBe("d1");
  await click(button("Add 1 card"));
  const saved = await db.cards.toArray();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    front: "Is consent once?",
    deckId: "d1",
    citation: { noteId: "n1" },
  });
  expect(host.querySelector(".drafts-panel")).toBeNull();
  expect(host.querySelector("h1")?.textContent).toBe("Anthropology");
});

it("opens from a page with that page chosen, and goes back to it", async () => {
  makeCardsFrom({ place: "library", page: "n1" });
  await render();
  const row = host.querySelector<HTMLInputElement>(".source-row input")!;
  expect(row.checked).toBe(true);
  expect(host.querySelector(".sources-panel .pill")?.textContent).toBe("1/6");
  const send = button("Make cards", host.querySelector(".generate-panel")!)!;
  expect(send.disabled).toBe(false);
  expect(host.querySelector(".request-text")?.textContent).toContain(
    "Informed consent is an ongoing conversation",
  );
  await click(button("Back to page"));
  expect(opened).toEqual(["n1"]);
  // Review itself is back at its deck list for the next visit.
  expect(host.querySelector(".generate-panel")).toBeNull();

  // From a transcript in Lectures, going back returns to Lectures; a second
  // entry starts with a fresh choice.
  await act(async () => makeCardsFrom({ place: "lectures", page: "n1" }));
  await settle();
  expect(
    host.querySelector<HTMLInputElement>(".source-row input")!.checked,
  ).toBe(true);
  await click(button("Back to Lectures"));
  expect(went).toEqual(["lectures"]);
});

it("deletes a deck but keeps its cards when asked", async () => {
  await db.decks.add({ id: "d1", name: "Old deck", createdAt: 1 });
  await db.cards.add(card({ id: "c1", deckId: "d1" }));
  show({ kind: "deck", deck: "d1" });
  await render();
  await click(button("Deck actions"));
  await click(button("Delete deck…"));
  expect(host.querySelector("dialog")?.textContent).toContain(
    "Keep them, with no deck",
  );
  await click(button("Delete deck"));
  expect(await db.decks.count()).toBe(0);
  expect((await db.cards.get("c1"))?.deckId).toBeUndefined();
  expect(host.querySelector("h1")?.textContent).toBe("Review");
});

it("imports a card file into the chosen deck and reports skipped rows", async () => {
  await db.decks.add({ id: "d1", name: "Imported", createdAt: 1 });
  show({ kind: "deck", deck: "d1" });
  await render();
  await click(button("Deck actions"));
  await click(button("Import cards…"));
  const input = host.querySelector(
    'dialog input[type="file"]',
  ) as HTMLInputElement;
  const file = new File(
    ["front,back\nOne,1\nTwo,2\nNo answer,\n"],
    "cards.csv",
    {
      type: "text/csv",
    },
  );
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () =>
    input.dispatchEvent(new Event("change", { bubbles: true })),
  );
  await settle();
  expect(host.querySelector(".import-summary")?.textContent).toBe(
    "2 cards found · 1 row skipped (empty or too long)",
  );
  expect((host.querySelector("dialog select") as HTMLSelectElement).value).toBe(
    "d1",
  );
  await click(button("Import 2 cards"));
  expect((await db.cards.toArray()).map((c) => [c.front, c.deckId])).toEqual(
    expect.arrayContaining([
      ["One", "d1"],
      ["Two", "d1"],
    ]),
  );
});

it("adds a card with Ctrl+Enter from its text box, not with Enter", async () => {
  await render();
  await click(button("Write a card"));
  const box = (name: string) =>
    document.querySelector(
      `dialog textarea[name=${name}]`,
    ) as HTMLTextAreaElement;
  box("front").value = "Why ask again?";
  box("back").value = "Consent is ongoing.";
  const press = async (init: KeyboardEventInit) => {
    await act(async () => {
      box("back").dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );
    });
    await settle();
  };
  await press({});
  expect(await db.cards.count()).toBe(0);
  await press({ ctrlKey: true });
  expect(await db.cards.toArray()).toMatchObject([
    { front: "Why ask again?", back: "Consent is ongoing." },
  ]);
  expect(document.querySelector("dialog")).toBeNull();
});
