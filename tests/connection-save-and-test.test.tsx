// @vitest-environment jsdom
// Made-up keys and a stubbed provider: no request leaves this process.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useLiveQuery } from "dexie-react-hooks";
import { credentials } from "../src/ai/credentials";
import { generate } from "../src/ai/providers";
import { db, getSettings, updateSettings } from "../src/core/db";
import { defaultSettings } from "../src/core/schema";
import { AppContext, type AppContextType } from "../src/ui/context";
import { Connections } from "../src/ui/Connections";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const cloud = "https://api.example.test/v1";
const fetchStub = vi.fn<typeof fetch>();
let root: Root, host: HTMLElement;

function App() {
  const settings = useLiveQuery(() => db.settings.get("main"));
  if (!settings) return null;
  const value = {
    settings,
    run: (fn: () => Promise<unknown>) => fn(),
  } as unknown as AppContextType;
  return (
    <AppContext.Provider value={value}>
      <Connections />
    </AppContext.Provider>
  );
}
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;
const click = (name: string) => act(async () => button(name).click());
const type = (label: string, value: string) =>
  act(async () => {
    const input = [...host.querySelectorAll("label")].find((l) =>
      l.textContent?.startsWith(label),
    )!.control!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const shows = (text: string) =>
  vi.waitFor(async () => {
    await act(async () => {});
    expect(host.textContent).toContain(text);
  });

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchStub);
  await updateSettings({
    provider: {
      ...defaultSettings.provider,
      protocol: "openai",
      baseUrl: cloud,
      model: "cloud-model",
      freeOnly: false,
    },
  });
  await credentials.save("primary", cloud, "made-up-cloud-key");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<App />));
  await shows("Key saved");
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await credentials.remove("primary");
  fetchStub.mockReset();
  vi.unstubAllGlobals();
});

it("uses a keyless server on this computer after an online connection", async () => {
  await type("API endpoint", "http://localhost:11434/v1/");
  await type("Model ID", "local-model");
  await click("Save connection");
  await shows("Connection saved.");
  fetchStub.mockResolvedValue(
    Response.json({
      choices: [{ message: { content: "Four" }, finish_reason: "stop" }],
    }),
  );
  const { provider } = await getSettings();
  await expect(
    generate(provider, "2 + 2?", new AbortController().signal),
  ).resolves.toBe("Four");
  const [url, init] = fetchStub.mock.calls[0];
  expect(url).toBe("http://localhost:11434/v1/chat/completions");
  // The online service's key stays with the online service.
  expect(JSON.stringify(init)).not.toContain("made-up-cloud-key");
});

it("reports a limit only when the provider reported one", async () => {
  fetchStub.mockResolvedValueOnce(
    new Response("404 page not found", { status: 404 }),
  );
  await click("Test connection");
  await shows(
    "HTTP 404. Check the API endpoint, key and model ID in Settings.",
  );
  expect(host.textContent).not.toContain("limit was reached");
  fetchStub.mockResolvedValueOnce(new Response("<html>", { status: 500 }));
  await click("Test connection");
  await shows("HTTP 500. The server had a problem. Try again later.");
  fetchStub.mockResolvedValueOnce(new Response("", { status: 429 }));
  await click("Test connection");
  await shows("The provider says the limit was reached.");
});

it("does not ask for a key for a server on this computer", async () => {
  await type("API endpoint", "http://localhost:11434/v1");
  await type("Model ID", "local-model");
  // The saved online key is not this server's, and it can still be deleted.
  await shows("Key optional");
  expect(host.textContent).not.toContain("Re-enter key");
  expect(button("Delete key").disabled).toBe(false);
  await click("Test connection");
  await shows("Save the connection first, then test it.");
  expect(fetchStub).not.toHaveBeenCalled();
  await click("Save connection");
  await shows("Connection saved.");
  fetchStub.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await click("Test connection");
  await shows("could not reach the server on this computer");
  fetchStub.mockResolvedValueOnce(
    Response.json({
      choices: [
        {
          message: { content: '{"answers":[{"id":"q1","choices":[2]}]}' },
          finish_reason: "stop",
        },
      ],
    }),
  );
  await click("Test connection");
  await shows("It works.");
  const [url, init] = fetchStub.mock.calls[1];
  expect(url).toBe("http://localhost:11434/v1/chat/completions");
  expect(JSON.stringify(init)).not.toContain("made-up-cloud-key");
});

it("still asks for the key again when the online service changes", async () => {
  await type("API endpoint", "https://other.example.test/v1");
  await shows("Re-enter key");
});
