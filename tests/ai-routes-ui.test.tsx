// @vitest-environment jsdom
// Synthetic settings only: no keys, no requests, no learning data.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  defaultSettings,
  type Settings as SettingsType,
} from "../src/core/schema";
import { AppContext, type AppContextType } from "../src/ui/context";
import { Settings } from "../src/modules/Settings";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement;

const paid: SettingsType = {
  ...defaultSettings,
  provider: {
    protocol: "openai",
    baseUrl: "https://example.org/v1",
    model: "study-model",
    maxTokens: 1200,
    contextChars: 16000,
    instruction: "",
  },
};

function render(settings: SettingsType) {
  const value = {
    notes: [],
    tasks: [],
    cards: [],
    decks: [],
    settings,
    route: "settings",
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
        <Settings />
      </AppContext.Provider>,
    ),
  );
}

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("opens AI settings on where each feature runs and what it sends", async () => {
  await render(paid);
  const section = host.querySelector('[aria-labelledby="set-ai"]')!;
  const routes = section.querySelector(".ai-routes")!;
  // Status before settings: the summary comes before the connection controls.
  expect(section.firstElementChild?.nextElementSibling).toBe(routes);
  expect(routes.querySelector(".ai-routes-summary")?.textContent).toBe(
    "AI assistant and summaries, Study quiz answers and making cards use example.org. Everything else runs on this computer. 3 of 4 features are ready to use.",
  );
  const rows = [...routes.querySelectorAll("li")].map((li) => ({
    name: li.querySelector(".ai-route-name")?.textContent,
    where: li.querySelector(".ai-route-where")?.textContent,
    sent: li.querySelector(".ai-route-sent")?.textContent,
  }));
  expect(rows).toEqual([
    {
      name: "AI assistant and summaries",
      where: "example.org · study-model",
      sent: "Sent online: Your question and the pages you choose",
    },
    {
      name: "Study quiz answers",
      where: "example.org · study-model",
      sent: "Sent online: Each quiz with its pictures, and the lecture before it",
    },
    {
      name: "Making cards",
      where: "example.org · study-model",
      sent: "Sent online: The pages you make cards from",
    },
    // jsdom is neither the desktop app nor Edge: the loopback speech adapter.
    {
      name: "Lecture transcripts",
      where: "A server on this computer (127.0.0.1:8765)",
      sent: "Sent online: Nothing",
    },
  ]);
});

it("moves to the control that fixes a row", async () => {
  await render(paid);
  const study = [...host.querySelectorAll(".ai-routes li")][1];
  expect(study.querySelector(".ai-route-issue")?.textContent).toContain(
    "it guesses each quiz without reading the lecture",
  );
  const setUp = study.querySelector("button")!;
  await act(async () => setUp.click());
  expect(document.activeElement?.closest("#ai-where")).toBeTruthy();
});
