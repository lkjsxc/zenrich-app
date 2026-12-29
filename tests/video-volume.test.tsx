// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useLiveQuery } from "dexie-react-hooks";

/** The desktop side: what the workspace last asked for (study.rs). */
let native: (number | null)[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: any) => {
    if (command === "browser_volume") native.push(args.volume);
  }),
}));

import { createPageVolume } from "../companion/page-volume";
import { db, getSettings } from "../src/core/db";
import { defaultSettings } from "../src/core/schema";
import { resetVideoVolume, useVideoVolume } from "../src/core/video-volume";
import { AppContext } from "../src/ui/context";
import { VideoVolume } from "../src/ui/VideoVolume";

let root: Root | undefined, host: HTMLElement;
function Workspace() {
  const settings = useLiveQuery(() => getSettings()) ?? defaultSettings;
  useVideoVolume(settings.videoVolume);
  return (
    <AppContext.Provider
      value={
        {
          settings,
          run: async (fn: () => Promise<unknown>) => (await fn(), true),
        } as any
      }
    >
      <VideoVolume showValue />
    </AppContext.Provider>
  );
}
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 60)));
async function startApp() {
  root?.unmount();
  resetVideoVolume();
  native = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<Workspace />));
  await settle();
}
async function slide(percent: number) {
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, String(percent));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}
const press = async () => {
  await act(async () => host.querySelector("button")!.click());
  await settle();
};
const fire = (on: Element, type: string) => on.dispatchEvent(new Event(type));
/** jsdom has no players: a video whose volume is a plain, evented value. */
function video(doc: Document, volume = 1) {
  const v = doc.createElement("video");
  Object.defineProperty(v, "volume", {
    get: () => volume,
    set: (next: number) => {
      volume = next;
      fire(v, "volumechange");
    },
  });
  doc.body.append(v);
  return v;
}

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (window as any).__TAURI_INTERNALS__ = {};
  document.body.innerHTML = "";
  await db.settings.clear();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.useRealTimers();
});

it("plays the next video at the chosen volume, also after a restart", async () => {
  await startApp();
  // Nothing chosen: Study's players are left alone.
  expect(native).toEqual([]);
  await slide(35);
  expect(native.at(-1)).toBe(0.35);
  await startApp();
  expect(native).toEqual([0.35]);
  expect(host.querySelector("output")!.textContent).toBe("35%");

  const page = document.implementation.createHTMLDocument();
  createPageVolume(page).set(native.at(-1)!);
  for (let material = 0; material < 2; material++) {
    const v = video(page);
    fire(v, "loadstart");
    // The player restores a volume of its own while it starts.
    v.volume = 0.9;
    fire(v, "loadedmetadata");
    v.volume = 0.8;
    fire(v, "play");
    expect(v.volume).toBe(0.35);
    v.remove();
  }
});

it("mutes and comes back to the same volume", async () => {
  await startApp();
  await slide(60);
  await press();
  expect(native.at(-1)).toBe(0);
  await startApp();
  expect(native).toEqual([0]);
  await press();
  expect(native.at(-1)).toBe(0.6);
  await slide(0);
  await press();
  expect(native.at(-1)).toBe(0.5);
});

it("reaches a video in a material frame", () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  const inner = document.implementation.createHTMLDocument();
  const volume = createPageVolume(document);
  volume.set(0.2);
  const v = video(inner);
  Object.defineProperty(frame, "contentDocument", { value: inner });
  fire(frame, "load");
  expect(v.volume).toBe(0.2);
  volume.set(0.4);
  expect(v.volume).toBe(0.4);
});

it("leaves the student's change in Study's player until the next video", () => {
  vi.useFakeTimers();
  const page = document.implementation.createHTMLDocument();
  const volume = createPageVolume(page);
  volume.set(0.3);
  const v = video(page);
  // The click that opened the video is not a change of its volume.
  fire(page.body, "keydown");
  page.dispatchEvent(new Event("keydown"));
  vi.advanceTimersByTime(100);
  fire(v, "loadstart");
  fire(v, "loadedmetadata");
  v.volume = 1;
  expect(v.volume).toBe(0.3);
  vi.advanceTimersByTime(5000);
  page.dispatchEvent(new Event("keydown"));
  vi.advanceTimersByTime(50);
  v.volume = 0.7;
  fire(v, "play");
  volume.set(0.3);
  expect(v.volume).toBe(0.7);
  // The same player loads the next material.
  fire(v, "loadstart");
  expect(v.volume).toBe(0.3);
});

it("ends a mute in Study's player with that video or a change in Zenrich", () => {
  vi.useFakeTimers();
  const page = document.implementation.createHTMLDocument();
  const volume = createPageVolume(page);
  volume.set(0.3);
  const v = video(page);
  let muted = false;
  Object.defineProperty(v, "muted", {
    get: () => muted,
    set: (next: boolean) => {
      muted = next;
      fire(v, "volumechange");
    },
  });
  const load = () => {
    fire(v, "loadstart");
    fire(v, "loadedmetadata");
    vi.advanceTimersByTime(5000);
  };
  const muteByHand = () => {
    page.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(50);
    v.muted = true;
    vi.advanceTimersByTime(5000);
  };
  load();
  muteByHand();
  fire(v, "play");
  volume.set(0.3);
  expect(v.muted).toBe(true);
  // The same player loads the next material.
  load();
  expect([v.muted, v.volume]).toEqual([false, 0.3]);
  muteByHand();
  volume.set(0.6);
  expect([v.muted, v.volume]).toEqual([false, 0.6]);
  // A player that mutes itself, to be allowed to start, is left alone.
  v.muted = true;
  fire(v, "playing");
  expect(v.muted).toBe(true);
});

it("gives up on a player that insists, instead of looping", () => {
  const page = document.implementation.createHTMLDocument();
  const volume = createPageVolume(page);
  const v = video(page);
  let changes = 0;
  v.addEventListener("volumechange", () => {
    if (v.volume !== 1 && ++changes < 1000) v.volume = 1;
  });
  volume.set(0.5);
  expect(changes).toBeLessThan(50);
});
