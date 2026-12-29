// @vitest-environment jsdom
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useLiveQuery } from "dexie-react-hooks";
import type { UniversityBrowserView } from "../src/core/desktop-browser";

/** The desktop side, as browser/volume.rs keeps it. */
let tabs: UniversityBrowserView[] = [];
let start = 1;
let asked: { target: string; volume: number; muted: boolean | null }[] = [];
let refuse = false;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: any) => {
    if (command === "browser_views") return { tabs, active: null };
    if (command !== "browser_volume") return;
    if (refuse) throw "Browser is closed.";
    asked.push(args);
    if (["all", "start"].includes(args.target)) start = args.volume;
    tabs = tabs.map((t) =>
      args.target === "all" || args.target === t.label
        ? { ...t, volume: args.volume, muted: args.muted ?? t.muted }
        : t,
    );
  }),
}));

import {
  INSTALLED,
  installTabVolume,
  isSignIn,
  startTabVolume,
} from "../companion/tab-volume";
import { db, getSettings } from "../src/core/db";
import { defaultSettings } from "../src/core/schema";
import { AppContext } from "../src/ui/context";
import {
  resetBrowserState,
  useUniversityBrowser,
} from "../src/ui/browser-state";
import {
  AllTabsVolume,
  tabHeard,
  TabVolume,
  useStartVolume,
} from "../src/ui/TabVolume";

let root: Root | undefined, host: HTMLElement;
const onError = vi.fn();
function Workspace() {
  const settings = useLiveQuery(() => getSettings()) ?? defaultSettings;
  useStartVolume(settings.tabVolume);
  const { tabs } = useUniversityBrowser();
  return (
    <AppContext.Provider
      value={
        {
          settings,
          run: async (fn: () => Promise<unknown>) => (await fn(), true),
        } as any
      }
    >
      {tabs.map((t) => (
        <div id={t.label} key={t.label}>
          <TabVolume view={t} onError={onError} />
        </div>
      ))}
      <div id="settings">
        <AllTabsVolume />
      </div>
    </AppContext.Provider>
  );
}
const settle = (ms = 80) =>
  act(() => new Promise<void>((r) => setTimeout(r, ms)));
/** Longer than the pause after which a level is kept. */
const rested = () => settle(500);
const tab = (n: number, more = {}): UniversityBrowserView => ({
  label: `university-tab-${n}`,
  kind: "tab",
  address: "https://portal.zen.ac.jp/uprx/",
  title: "",
  loading: false,
  status: "",
  volume: start,
  muted: false,
  ...more,
});
async function startApp() {
  await act(async () => root?.unmount());
  resetBrowserState();
  asked = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<Workspace />));
  await settle();
}
const at = (id: string | number) =>
  host.querySelector(
    typeof id === "number" ? `#university-tab-${id}` : `#${id}`,
  )!;
async function slide(id: string | number, percent: number) {
  const input = at(id).querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, String(percent));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}
const press = async (id: number) => {
  await act(async () => at(id).querySelector("button")!.click());
  await settle();
};
const shown = (id: string | number) => at(id).querySelector("input")!.value;

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (window as any).__TAURI_INTERNALS__ = {};
  document.body.innerHTML = "";
  start = 1;
  refuse = false;
  tabs = [tab(1), tab(2)];
  onError.mockClear();
  await db.settings.clear();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

it("changes one tab, and new tabs start there, also after a restart", async () => {
  await startApp();
  // Nothing chosen yet: nothing to tell the desktop app.
  expect(asked).toEqual([]);
  await slide(1, 35);
  await rested();
  expect(tabs.map(tabHeard)).toEqual([0.35, 1]);
  expect([shown(1), shown(2), shown("settings")]).toEqual(["35", "100", "35"]);
  expect(start).toBe(0.35);
  start = 1;
  tabs = [];
  await startApp();
  expect(start).toBe(0.35);
});

it("mutes one tab and comes back to its level; a mute is never kept", async () => {
  await startApp();
  await slide(1, 60);
  await rested();
  await press(1);
  await rested();
  expect(tabs[0]).toMatchObject({ volume: 0.6, muted: true });
  expect(tabHeard(tabs[1])).toBe(1);
  expect([shown(1), start]).toEqual(["0", 0.6]);
  await press(1);
  expect(tabs[0]).toMatchObject({ volume: 0.6, muted: false });
  // Down to nothing by hand: the next tab is not silent.
  await slide(1, 0);
  await rested();
  expect([tabHeard(tabs[0]), start]).toEqual([0, 0.6]);
  await press(1);
  expect(tabHeard(tabs[0])).toBe(0.6);
});

it("keeps the level chosen by hand, not the one a mute ends on", async () => {
  await startApp();
  // Muted right after the slide: the level is still the last one chosen.
  await slide(1, 35);
  await press(1);
  await rested();
  expect(start).toBe(0.35);
  await slide(2, 30);
  await rested();
  await press(1);
  await rested();
  expect([tabHeard(tabs[0]), start]).toEqual([0.35, 0.3]);
});

it("shows in Settings what a tab changed after a slide to nothing", async () => {
  await startApp();
  await slide("settings", 0);
  await rested();
  await slide(1, 40);
  await rested();
  expect(shown("settings")).toBe("40");
});

it("sets every tab from Settings and leaves a muted one muted", async () => {
  await startApp();
  await press(2);
  await slide("settings", 40);
  await rested();
  expect(tabs.map((t) => [t.volume, t.muted])).toEqual([
    [0.4, false],
    [0.4, true],
  ]);
  expect((await getSettings()).tabVolume).toBe(0.4);
});

it("keeps the level of a drag when the tab goes away", async () => {
  await startApp();
  await slide(1, 25);
  await act(async () => root!.unmount());
  root = undefined;
  await settle();
  expect((await getSettings()).tabVolume).toBe(0.25);
});

it("says why and shows the real level when the tab cannot be changed", async () => {
  await startApp();
  refuse = true;
  await slide(1, 20);
  expect(onError).toHaveBeenCalled();
  expect(shown(1)).toBe("100");
});

it("takes over the volume chosen for videos, without its mute", async () => {
  await db.delete();
  const old = new Dexie("zenrich");
  old.version(8).stores({ settings: "id" });
  await old.table("settings").put({
    ...defaultSettings,
    videoVolume: { level: 0.45, muted: true },
  });
  old.close();
  await db.open();
  const settings = await getSettings();
  expect(settings.tabVolume).toBe(0.45);
  expect(settings).not.toHaveProperty("videoVolume");
});

/** A page of its own, with the engine's volume as it really is. */
function page() {
  const frame = document.body.appendChild(document.createElement("iframe"));
  const win = frame.contentWindow as Window & typeof globalThis;
  const real = Object.getOwnPropertyDescriptor(
    win.HTMLMediaElement.prototype,
    "volume",
  )!.get!;
  // jsdom has no player.
  win.HTMLMediaElement.prototype.play = async () => {};
  return {
    win,
    heard: (v: HTMLMediaElement) => Math.round(real.call(v) * 1000) / 1000,
  };
}

it("scales what the page chooses, and the page sees its own value", async () => {
  const { win, heard } = page();
  const set = installTabVolume(win, 0.5);
  const v = win.document.createElement("video");
  win.document.body.append(v);
  v.dispatchEvent(new win.Event("loadstart"));
  expect([v.volume, heard(v)]).toEqual([1, 0.5]);
  v.volume = 0.8;
  set(0.35);
  expect([v.volume, heard(v)]).toEqual([0.8, 0.28]);
  expect(() => (v.volume = 2)).toThrow();
  // Silent, and the page's own slider still hears about its change.
  set(0);
  await settle(20);
  const changed = vi.fn();
  v.addEventListener("volumechange", changed);
  v.volume = 0.4;
  await settle(20);
  expect(changed).toHaveBeenCalledTimes(1);
  expect([v.volume, heard(v)]).toEqual([0.4, 0]);
  set(1);
  expect([v.volume, heard(v)]).toEqual([0.4, 0.4]);
});

it("reaches a sound outside the document and never counts twice", () => {
  const { win, heard } = page();
  const set = installTabVolume(win, 0.5);
  expect(installTabVolume(win, 0.5)).toBe(set);
  const a = new win.Audio();
  void a.play();
  expect([a.volume, heard(a)]).toEqual([1, 0.5]);
  const holder = win.document.createElement("div");
  holder.innerHTML = "<audio autoplay></audio>";
  for (const made of [holder.firstChild, holder.cloneNode(true).firstChild])
    expect(heard(made as HTMLMediaElement)).toBe(0.5);
});

it("leaves sign-in pages alone", () => {
  expect(isSignIn("auth.zenid.jp", "/u/login")).toBe(true);
  expect(isSignIn("zen.ac.jp", "/mypage_login")).toBe(true);
  for (const host of ["zen.ac.jp", "www.nnn.ed.nico", "embed.nicovideo.jp"])
    expect(isSignIn(host, "/")).toBe(false);
  const { win } = page();
  startTabVolume(
    {
      ...{ location: { hostname: "account.nicovideo.jp", pathname: "/login" } },
      document: win.document,
    } as any,
    0.5,
  );
  expect(INSTALLED in win).toBe(false);
});
