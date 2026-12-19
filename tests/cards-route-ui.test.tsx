// @vitest-environment jsdom
// Synthetic settings and pages only: no keys, no requests, no learning data.
// After This computer is chosen in Settings, Make cards must not send pages
// to the online service kept from before unless it is picked on that visit.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { defaultSettings, type Settings } from "../src/core/schema";
import { AppContext, type AppContextType } from "../src/ui/context";
import { db, newNote } from "../src/core/db";
import { generate } from "../src/ai/providers";
import { localProvider } from "../src/ai/local-provider";
import { Review } from "../src/modules/Review";
import { makeCardsFrom } from "../src/ui/review/model";

vi.mock("../src/ai/providers", async (original) => ({
  ...(await original<typeof import("../src/ai/providers")>()),
  generate: vi.fn(),
}));
// The desktop app with the study model downloaded.
vi.mock("../src/ai/local-provider", async (original) => ({
  ...(await original<typeof import("../src/ai/local-provider")>()),
  localSupported: () => true,
}));
vi.mock("../src/ai/local", async (original) => ({
  ...(await original<typeof import("../src/ai/local")>()),
  localSupported: () => true,
  localStatus: async () => ({
    state: "ready",
    asset: "model",
    bytes: 1,
    total: 1,
    model: "synthetic",
  }),
}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const keptOnline = {
  protocol: "openai" as const,
  baseUrl: "https://openrouter.ai/api/v1",
  model: "vendor/model:free",
  maxTokens: 1200,
  contextChars: 16000,
  instruction: "",
};
const settings: Settings = {
  ...defaultSettings,
  provider: localProvider,
  lastOnlineProvider: keptOnline,
};
const page = newNote({
  id: "n1",
  title: "Synthetic page",
  body: "Photosynthesis turns light into chemical energy.",
  course: "Biology",
});
let root: Root, host: HTMLElement;

function render() {
  const value = {
    notes: [page],
    tasks: [],
    cards: [],
    decks: [],
    settings,
    route: "review",
    query: "",
    setQuery() {},
    noteId: null,
    openNote() {},
    openInLibrary() {},
    go() {},
    notify() {},
    run: async (fn: () => Promise<unknown>) => {
      await fn();
      return true;
    },
  } as unknown as AppContextType;
  return act(async () =>
    root.render(
      <AppContext.Provider value={value}>
        <Review />
      </AppContext.Provider>,
    ),
  );
}
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
  });
const radio = (text: RegExp) =>
  [...host.querySelectorAll<HTMLInputElement>('input[name="where"]')].find(
    (r) => text.test(r.closest("label")?.textContent ?? ""),
  )!;
const send = () =>
  [...host.querySelectorAll<HTMLButtonElement>(".generate-panel button")].find(
    (b) => b.textContent?.trim() === "Make cards",
  )!;
async function makeCards() {
  await act(async () => send().click());
  await settle();
  return vi.mocked(generate).mock.lastCall?.[0];
}

beforeEach(async () => {
  // Make cards remembers an online pick from when Settings was online.
  localStorage.clear();
  localStorage.setItem(
    "zenrich-card-maker",
    JSON.stringify({ count: "5", language: "", where: "online" }),
  );
  vi.mocked(generate).mockReset();
  vi.mocked(generate).mockResolvedValue(
    JSON.stringify({
      cards: [
        {
          front: "What does photosynthesis make?",
          back: "Chemical energy.",
          source: "S1",
          quote: "chemical energy",
        },
      ],
    }),
  );
  await db.delete();
  await db.open();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("makes cards on this computer as chosen in Settings, and online only when picked on that visit", async () => {
  makeCardsFrom({ place: "library", page: "n1" });
  await render();
  await settle();
  expect(radio(/This computer/).checked).toBe(true);
  expect(radio(/vendor\/model:free/).checked).toBe(false);
  expect(host.querySelector(".footnote")?.textContent).toContain(
    "nothing leaves it",
  );
  expect(await makeCards()).toEqual(localProvider);

  // Picking the online service sends to it on this visit only.
  await act(async () => radio(/vendor\/model:free/).click());
  await settle();
  expect(await makeCards()).toEqual(keptOnline);
  expect(JSON.parse(localStorage.getItem("zenrich-card-maker")!).where).toBe(
    "online",
  );

  // The next visit starts on this computer again.
  await act(async () => root.unmount());
  root = createRoot(host);
  makeCardsFrom({ place: "library", page: "n1" });
  await render();
  await settle();
  expect(radio(/This computer/).checked).toBe(true);
  expect(await makeCards()).toEqual(localProvider);
});
