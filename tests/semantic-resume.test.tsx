// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { db, newNote } from "../src/core/db";

vi.mock("../src/ai/local", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  localSupported: () => true,
  prepareEmbeddings: vi.fn(),
  embedLocal: async (texts: string[]) => texts.map(() => [1, 0]),
}));

it("goes on reading pages after a restart when it was left on", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("zenrich.semanticSearch", "on");
  await db.notes.put(newNote({ title: "edited", body: "speed" }));
  const { indexStatus, pause } = await import("../src/search");
  const { MeaningSettings } = await import("../src/ui/MeaningSearch");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<MeaningSettings />));
    await act(() => vi.waitFor(() => expect(indexStatus().at).toBe("ready")));
    expect(await db.vectors.count()).toBe(1);
  } finally {
    await act(async () => {
      root.unmount();
      pause();
    });
    await db.delete();
  }
});
