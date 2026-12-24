// @vitest-environment jsdom
// Made-up key and recording, stubbed speech server: nothing leaves this process.
import "fake-indexeddb/auto";
import { Blob as StoredBlob } from "node:buffer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useLiveQuery } from "dexie-react-hooks";
import { credentials } from "../src/ai/credentials";
import { SPEECH_ID } from "../src/ai/transcription";
import { AUDIO_RATE } from "../src/core/audio";
import { db, getSettings, newNote, updateSettings } from "../src/core/db";
import { Lectures } from "../src/modules/Lectures";
import { AppContext, type AppContextType } from "../src/ui/context";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const cloud = "https://speech.example.test/v1";
const fetchStub = vi.fn<typeof fetch>();
let root: Root, host: HTMLElement;

function App() {
  const settings = useLiveQuery(() => db.settings.get("main"));
  const notes = useLiveQuery(() => db.notes.toArray());
  if (!settings || !notes) return null;
  const value = {
    settings,
    notes,
    run: (fn: () => Promise<unknown>) => fn(),
  } as unknown as AppContextType;
  return (
    <AppContext.Provider value={value}>
      <Lectures />
    </AppContext.Provider>
  );
}
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === name,
  )!;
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
const eventually = (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {});
    check();
  });

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchStub);
  vi.stubGlobal(
    "AudioContext",
    class {
      decodeAudioData = async () => ({
        duration: 1,
        length: AUDIO_RATE,
        sampleRate: AUDIO_RATE,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array(AUDIO_RATE),
      });
      close = async () => {};
    },
  );
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_: string, _options: unknown, run: (lock: object) => unknown) =>
        run({}),
    },
  });
  URL.createObjectURL = () => "blob:recording";
  URL.revokeObjectURL = () => {};
  // An online speech service was used first, and its key is still saved.
  await updateSettings({ speech: { baseUrl: cloud, model: "cloud-speech" } });
  await credentials.save(SPEECH_ID, cloud, "made-up-speech-key");
  await db.media.add({
    id: "audio",
    name: "lecture.wav",
    type: "audio/wav",
    // jsdom's own Blob does not survive the test database.
    blob: new StoredBlob(["test"]) as Blob,
  });
  await db.notes.add(
    newNote({ kind: "lecture", title: "Recording", mediaId: "audio" }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<App />));
  await eventually(() => expect(button("Transcribe audio")).toBeTruthy());
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await credentials.remove(SPEECH_ID);
  await Promise.all([
    db.notes.clear(),
    db.media.clear(),
    db.transcriptionJobs.clear(),
  ]);
  fetchStub.mockReset();
  delete (navigator as any).locks;
  vi.unstubAllGlobals();
});

it("transcribes with a keyless speech server on this computer", async () => {
  await type("Speech API base URL", "http://localhost:9000/v1");
  await type("Speech model ID", "local-speech");
  await click("Save speech connection");
  await eventually(() =>
    expect(host.querySelector(".badge")!.textContent).toBe("Key optional"),
  );
  expect((await getSettings()).speech).toEqual({
    baseUrl: "http://localhost:9000/v1",
    model: "local-speech",
  });
  expect(button("Transcribe audio").disabled).toBe(false);
  fetchStub.mockResolvedValue(Response.json({ text: "文字起こしの本文" }));
  await click("Transcribe audio");
  await eventually(() =>
    expect(host.textContent).toContain("Transcript saved"),
  );
  expect(fetchStub).toHaveBeenCalledTimes(1);
  const [url, init] = fetchStub.mock.calls[0];
  expect(url).toBe("http://localhost:9000/v1/audio/transcriptions");
  // The online service's key stays with the online service.
  expect(init!.headers).toEqual({});
  const transcript = (await db.notes.toArray()).find(
    (n) => n.kind === "transcript",
  );
  expect(transcript!.body).toContain("文字起こしの本文");
});

it("still needs the key when another online speech service is chosen", async () => {
  await act(() =>
    updateSettings({
      speech: { baseUrl: "https://other.example.test/v1", model: "speech" },
    }),
  );
  await eventually(() =>
    expect(host.querySelector(".badge")!.textContent).toBe("Re-enter key"),
  );
  expect(button("Transcribe audio").disabled).toBe(true);
});
