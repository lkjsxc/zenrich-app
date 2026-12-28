// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UniversityBrowserView } from "../src/core/desktop-browser";

const calls: { command: string; args: any }[] = [];
let tabs: UniversityBrowserView[] = [];
let active: string | null = null;
// What browser_capture returns, or a string it rejects with.
let page: unknown = null;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: any) => {
    calls.push({ command, args });
    if (command === "browser_views") return { tabs, active };
    if (command === "workspace_inset") return { left: 0, top: 32 };
    if (command === "browser_open") {
      const label = "university-tab-9";
      tabs = [...tabs, view(args.url, { label })];
      active = label;
      return label;
    }
    if (command === "browser_capture") {
      if (typeof page === "string") throw page;
      return page;
    }
    if (command === "browser_download_read") {
      if (args.id !== 7)
        throw "That download is no longer available. Download it again.";
      return new TextEncoder().encode("Week 3 handout text.").buffer;
    }
    if (
      command === "browser_action" &&
      (args.action === "activate" || args.action === "focus")
    )
      active = args.label;
    if (command === "browser_action" && args.action === "close")
      tabs = tabs.filter((t) => t.label !== args.label);
    return undefined;
  }),
}));

// Shortcuts a focused page's engine sends to the workspace (browser/keys.rs).
let nativeShortcut: ((e: { payload: string }) => void) | undefined;
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handle: any) => {
    if (event === "browser-shortcut") nativeShortcut = handle;
    return () => {
      if (nativeShortcut === handle) nativeShortcut = undefined;
    };
  }),
}));

// Native menus (src/ui/native-menu.ts): the items and place of the last one.
let nativeMenu: { text: string; action: () => void }[] | null = null;
let nativeMenuAt: { x: number; y: number } | null = null;
vi.mock("@tauri-apps/api/menu", () => ({
  Menu: {
    new: vi.fn(async ({ items }: { items: any[] }) => ({
      popup: vi.fn(async (at: { x: number; y: number }) => {
        nativeMenu = items;
        nativeMenuAt = at;
      }),
      close: vi.fn(async () => {}),
    })),
  },
}));
const menuItems = () => nativeMenu?.map((i) => i.text) ?? [];
/** Choose `text` in the native menu shown last. */
async function choose(text: string) {
  const item = nativeMenu?.find((i) => i.text === text);
  if (!item) throw new Error(`no menu item ${text}: ${menuItems()}`);
  nativeMenu = null;
  await act(async () => item.action());
}

import { Workspace } from "../src/ui/Tiles";
import { Dialog } from "../src/ui/shared";
import { SESSION_KEY } from "../src/core/browser-tabs";
import { filled } from "../src/core/tiles";
import { db } from "../src/core/db";
import { defaultSettings } from "../src/core/schema";
import { importableDownload } from "../src/ui/DownloadImport";
import { AppContext } from "../src/ui/context";
import { openUniversity, resetBrowserState } from "../src/ui/browser-state";
import {
  navigate,
  resetTileStore,
  setMaximized,
  tileState,
  TILES_KEY,
} from "../src/ui/tiles-state";

function view(
  address: string,
  over: Partial<UniversityBrowserView> = {},
): UniversityBrowserView {
  return {
    label: "university-tab-1",
    kind: "tab",
    address,
    title: "",
    loading: false,
    status: "",
    ...over,
  };
}

const notify = vi.fn();
/** The workspace as the window shows it; a place draws only its name. */
function Browser() {
  return (
    <AppContext.Provider
      value={
        {
          settings: defaultSettings,
          notify,
          go: vi.fn(),
          run: async (fn: () => Promise<unknown>) => (await fn(), true),
        } as any
      }
    >
      <Workspace
        compact={false}
        renderPlace={(place) => <h1>{place}</h1>}
        footer={null}
        onError={notify}
      />
    </AppContext.Provider>
  );
}

/** Start from a saved arrangement: one tile, or tiles side by side. */
function seed(...tiles: { tabs: string[]; active?: string }[]) {
  const pane = (t: { tabs: string[]; active?: string }, i: number) => ({
    type: "pane",
    id: `t${i + 1}`,
    tabs: t.tabs,
    active: t.active ?? t.tabs[0],
  });
  const layout =
    tiles.length === 1
      ? pane(tiles[0], 0)
      : {
          type: "split",
          id: "s",
          dir: "row",
          sizes: tiles.map(() => 1 / tiles.length),
          children: tiles.map(pane),
        };
  localStorage.setItem(TILES_KEY, JSON.stringify({ layout, focus: "t1" }));
  resetTileStore();
}

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement;
beforeEach(() => {
  (window as any).__TAURI_INTERNALS__ = {};
  calls.length = 0;
  nativeMenu = null;
  nativeMenuAt = null;
  tabs = [];
  active = null;
  page = null;
  localStorage.clear();
  resetTileStore();
  resetBrowserState();
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    fn(0);
    return 0;
  });
  HTMLElement.prototype.getBoundingClientRect = function () {
    return new DOMRect(232, 160, 1048, 690);
  };
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as any).__TAURI_INTERNALS__;
});
const settle = (assert: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {});
    assert();
  });
const layouts = () => calls.filter((c) => c.command === "browser_layout");
/** The labels of the pages last shown. */
const shownPages = () =>
  (layouts().at(-1)?.args.places ?? []).map((p: any) => p.label);
const lastAction = () =>
  calls.filter((c) => c.command === "browser_action").at(-1)?.args;
const tabNames = () =>
  [...host.querySelectorAll('[role="tab"]')].map((t) => [
    t.textContent,
    t.getAttribute("aria-selected"),
  ]);
const press = (key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", {
    key,
    cancelable: true,
    bubbles: true,
    ...init,
  });
  act(() => {
    document.dispatchEvent(event);
  });
  return event;
};

it("starts on a New tab page and opens ZEN Study in its place", async () => {
  seed({ tabs: ["today", "new:a"], active: "new:a" });
  await act(async () => root.render(<Browser />));
  await settle(() => expect(host.textContent).toContain("Where to?"));
  expect(tabNames()).toEqual([
    ["Today", "false"],
    ["New tab", "true"],
  ]);
  // Nothing native is shown on a New tab page.
  expect(layouts()).toHaveLength(0);
  const study = [...host.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("ZEN Study"),
  )!;
  await act(async () => study.click());
  await settle(() =>
    expect(calls.find((c) => c.command === "browser_open")?.args).toEqual({
      url: "https://www.nnn.ed.nico/home",
    }),
  );
  // The page takes the New tab's place and is shown at the tile's viewport.
  await settle(() => expect(tabNames()[1]).toEqual(["ZEN Study", "true"]));
  expect(tabNames()).toHaveLength(2);
  expect(layouts().at(-1)?.args).toEqual({
    places: [
      {
        label: "university-tab-9",
        x: 232,
        y: 160,
        width: 1048,
        height: 690,
      },
    ],
  });
});

it("opens a Zenrich tool from a New tab page", async () => {
  seed({ tabs: ["today", "new:a"], active: "new:a" });
  await act(async () => root.render(<Browser />));
  await settle(() => expect(host.textContent).toContain("Where to?"));
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>(".newtab-place")]
      .find((b) => b.textContent === "Library")!
      .click(),
  );
  await settle(() =>
    expect(tabNames()).toEqual([
      ["Today", "false"],
      ["Library", "true"],
    ]),
  );
  expect(host.querySelector("h1")?.textContent).toBe("library");
});

it("shows tabs with titles, selects with the keyboard and hides the page under a dialog", async () => {
  tabs = [
    view("https://www.nnn.ed.nico/courses/9/chapters/3/movie/4", {
      label: "university-tab-1",
      title: "Statistics — Video 4",
    }),
    view("https://auth.zenid.jp", {
      label: "university-tab-2",
      title: "student@example.test",
      status: "Sign-in page",
    }),
    view("https://auth.zenid.jp", {
      label: "university-popup-3",
      kind: "popup",
    }),
  ];
  active = "university-tab-1";
  seed({
    tabs: ["today", "page:university-tab-1"],
    active: "page:university-tab-1",
  });
  function Harness() {
    const [dialog, setDialog] = React.useState(false);
    return (
      <>
        <button id="open-dialog" onClick={() => setDialog(true)}>
          Open dialog
        </button>
        {dialog && (
          <Dialog title="Confirm" onClose={() => setDialog(false)}>
            <button id="close-dialog" onClick={() => setDialog(false)}>
              Close
            </button>
          </Dialog>
        )}
        <Browser />
      </>
    );
  }
  await act(async () => root.render(<Harness />));
  // Pages the desktop app opened by itself join the tile that shows a page.
  await settle(() =>
    expect(tabNames()).toEqual([
      ["Today", "false"],
      ["Statistics — Video 4", "true"],
      ["Sign in", "false"],
      ["Sign in", "false"],
    ]),
  );
  expect(host.querySelector(".browser-address")?.textContent).toContain(
    "www.nnn.ed.nico/courses/9/chapters/3/movie/4",
  );
  await settle(() => expect(shownPages()).toEqual(["university-tab-1"]));

  const first = host.querySelector<HTMLButtonElement>("#tab-university-tab-1")!;
  first.focus();
  await act(async () =>
    first.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    ),
  );
  await settle(() =>
    expect(lastAction()).toMatchObject({
      label: "university-tab-2",
      action: "activate",
    }),
  );
  await settle(() =>
    expect(host.querySelector(".browser-notice")?.textContent).toContain(
      "Sign in to continue",
    ),
  );
  await settle(() => expect(shownPages()).toEqual(["university-tab-2"]));

  await act(async () =>
    host.querySelector<HTMLButtonElement>("#open-dialog")!.click(),
  );
  await settle(() => expect(shownPages()).toEqual([]));
  await act(async () =>
    host.querySelector<HTMLButtonElement>("#close-dialog")!.click(),
  );
  await settle(() => expect(shownPages()).toEqual(["university-tab-2"]));
});

it("shows a page in each tile and keeps them shown while a tile menu is open", async () => {
  tabs = [
    view("https://www.nnn.ed.nico/home", { label: "a" }),
    view("https://portal.zen.ac.jp/uprx/", { label: "b" }),
  ];
  seed({ tabs: ["page:a"] }, { tabs: ["page:b", "library"] });
  await act(async () => root.render(<Browser />));
  await settle(() => expect(shownPages()).toEqual(["a", "b"]));
  // A tool in front of the second tile hides its page; the first stays.
  await act(async () =>
    host.querySelector<HTMLButtonElement>("#tab-library")!.click(),
  );
  await settle(() => expect(shownPages()).toEqual(["a"]));
  const menu = host.querySelector<HTMLButtonElement>(
    '[data-tile="t1"] [aria-label="Tile menu"]',
  )!;
  const before = layouts().length;
  await act(async () => menu.click());
  // A native menu opens under the button (below the macOS title bar inset)
  // and draws above the pages, so no page hides for it.
  await settle(() =>
    expect(menuItems()).toEqual([
      "New tab",
      "New tile on the right",
      "New tile below",
      "Maximize tile",
      "Fold tile",
      "Close tile and its page",
    ]),
  );
  expect(nativeMenuAt).toMatchObject({ x: 232, y: 160 + 690 + 32 });
  expect(host.querySelector('[role="menu"]')).toBeNull();
  await act(async () => new Promise((r) => setTimeout(r, 50)));
  expect(
    layouts()
      .slice(before)
      .map((c) => c.args.places.length),
  ).not.toContain(0);
  expect(shownPages()).toEqual(["a"]);
  await choose("Maximize tile");
  // Maximized, the tile fills the workspace alone; Restore is one press.
  await settle(() =>
    expect(host.querySelectorAll("[data-tile]")).toHaveLength(1),
  );
  await settle(() => expect(shownPages()).toEqual(["a"]));
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Restore tile"]')!
      .click(),
  );
  await settle(() =>
    expect(host.querySelectorAll("[data-tile]")).toHaveLength(2),
  );
});

it("folds a tile to its strip, hiding its page, and opens it again", async () => {
  tabs = [
    view("https://www.nnn.ed.nico/home", { label: "a" }),
    view("https://portal.zen.ac.jp/uprx/", { label: "b" }),
  ];
  seed({ tabs: ["page:a", "library"] }, { tabs: ["page:b"] });
  await act(async () => root.render(<Browser />));
  await settle(() => expect(shownPages()).toEqual(["a", "b"]));
  const menu = (tile: string) =>
    host.querySelector<HTMLButtonElement>(
      `[data-tile="${tile}"] [aria-label="Tile menu"]`,
    )!;
  await act(async () => menu("t1").click());
  await settle(() => expect(menuItems()).toContain("Fold tile"));
  await choose("Fold tile");
  // Folded, the tile is an upright strip with no body; its page hides and
  // the other tile keeps the keys.
  const strip = host.querySelector('[data-tile="t1"]')!;
  expect(strip.className).toBe("tile folded upright");
  expect(strip.querySelector(".tile-body")).toBeNull();
  expect(host.querySelector('[data-tile="t2"] .tile-body')).toBeTruthy();
  await settle(() => expect(shownPages()).toEqual(["b"]));
  expect(tileState().focus).toBe("t2");
  // The last open tile cannot fold too.
  await act(async () => menu("t2").click());
  await settle(() => expect(menuItems()).toContain("Close tile and its page"));
  expect(menuItems()).not.toContain("Fold tile");
  // Choosing one of its tabs opens the tile with that tab in front.
  await act(async () =>
    host.querySelector<HTMLButtonElement>("#tab-library")!.click(),
  );
  await settle(() =>
    expect(host.querySelector('[data-tile="t1"]')!.className).toBe("tile"),
  );
  expect(tileState().focus).toBe("t1");
  // Folding again and pressing Unfold shows its page again.
  await act(async () => menu("t1").click());
  await settle(() => expect(menuItems()).toContain("Fold tile"));
  await choose("Fold tile");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Unfold tile"]')!
      .click(),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>("#tab-a")!.click(),
  );
  await settle(() => expect(shownPages()).toEqual(["a", "b"]));
});

it("handles browser shortcuts without reloading the workspace", async () => {
  tabs = [
    view("https://www.nnn.ed.nico/home", { label: "a" }),
    view("https://portal.zen.ac.jp/uprx/", { label: "b" }),
  ];
  active = "a";
  seed({ tabs: ["page:a", "page:b"] });
  await act(async () => root.render(<Browser />));
  await settle(() => expect(tabNames()).toHaveLength(2));
  const reload = press("r", { ctrlKey: true });
  expect(reload.defaultPrevented).toBe(true);
  await settle(() =>
    expect(lastAction()).toEqual({ label: "a", action: "reload" }),
  );
  press("Tab", { ctrlKey: true });
  await settle(() =>
    expect(lastAction()).toEqual({ label: "b", action: "activate" }),
  );
  press("w", { ctrlKey: true });
  await settle(() =>
    expect(lastAction()).toEqual({ label: "b", action: "close" }),
  );
  press("t", { ctrlKey: true });
  await settle(() => expect(host.textContent).toContain("Where to?"));
  await settle(() => expect(shownPages()).toEqual([]));
});

it("carries out shortcuts pressed while a page has focus, in that page's tile", async () => {
  tabs = [
    view("https://www.nnn.ed.nico/home", { label: "a" }),
    view("https://portal.zen.ac.jp/uprx/", { label: "b" }),
    view("https://www.nnn.ed.nico/courses/9", { label: "c" }),
  ];
  active = "a";
  seed({ tabs: ["page:a", "page:b"] }, { tabs: ["page:c"] });
  await act(async () => root.render(<Browser />));
  await settle(() => expect(shownPages()).toEqual(["a", "c"]));
  expect(nativeShortcut).toBeDefined();
  const send = (shortcut: string, label: string | null) =>
    act(() => nativeShortcut!({ payload: { shortcut, label } } as any));
  send("back", "c");
  await settle(() =>
    expect(lastAction()).toEqual({ label: "c", action: "back" }),
  );
  // Typing continues in the page the shortcut moved to.
  send("previous-tab", "a");
  await settle(() =>
    expect(lastAction()).toEqual({ label: "b", action: "focus" }),
  );
  send("close-tab", "b");
  await settle(() =>
    expect(lastAction()).toEqual({ label: "b", action: "close" }),
  );
  send("new-tab", "c");
  await settle(() =>
    expect(host.querySelector('[data-tile="t2"]')?.textContent).toContain(
      "Where to?",
    ),
  );
  await settle(() => expect(shownPages()).toEqual(["a"]));
  await act(async () => root.unmount());
  root = createRoot(host);
  expect(nativeShortcut).toBeUndefined();
});

it("leaves Option+arrow to text fields on macOS", async () => {
  seed({ tabs: ["assistant"] });
  await act(async () => root.render(<Browser />));
  const field = document.createElement("textarea");
  host.querySelector(".place")!.append(field);
  const platform = vi.spyOn(navigator, "platform", "get");
  const taken = (os: string, key: string) => {
    platform.mockReturnValue(os);
    const event = new KeyboardEvent("keydown", {
      key,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => void field.dispatchEvent(event));
    return event.defaultPrevented;
  };
  try {
    // Moves the caret by a word there; Back and Forward are Cmd+[ and Cmd+].
    expect(taken("MacIntel", "ArrowLeft")).toBe(false);
    expect(taken("MacIntel", "ArrowRight")).toBe(false);
    expect(taken("Win32", "ArrowLeft")).toBe(true);
  } finally {
    platform.mockRestore();
  }
});

it("shows a page opened from the sidebar while another tile is maximized", async () => {
  tabs = [view("https://www.nnn.ed.nico/courses/9", { label: "a" })];
  seed({ tabs: ["planner"] }, { tabs: ["page:a"] });
  await act(async () => root.render(<Browser />));
  await settle(() => expect(shownPages()).toEqual(["a"]));
  await act(async () => setMaximized("t1", true));
  await settle(() => expect(shownPages()).toEqual([]));
  await act(async () => {
    await openUniversity("https://portal.zen.ac.jp/uprx/");
  });
  await settle(() => expect(shownPages()).toEqual(["university-tab-9"]));
  // What the keys act on is what is shown.
  expect(filled(tileState().layout)?.id).toBe(tileState().focus);
});

it("opens pages beside the tool in use, and tools beside the page", async () => {
  tabs = [view("https://www.nnn.ed.nico/courses/9", { title: "Week 3" })];
  seed({ tabs: ["today"] }, { tabs: ["page:university-tab-1"] });
  await act(async () => root.render(<Browser />));
  await settle(() => expect(shownPages()).toEqual(["university-tab-1"]));
  // From Today (tile 1), a chapter opens in the tile that shows a page.
  await act(async () => {
    await openUniversity("https://www.nnn.ed.nico/courses/9/chapters/2");
  });
  await settle(() => expect(shownPages()).toEqual(["university-tab-9"]));
  expect(host.querySelector('[data-tile="t1"] h1')?.textContent).toBe("today");
  // From the page, Library takes Today's place in the tool tile.
  await act(async () => navigate("library"));
  await settle(() =>
    expect(host.querySelector('[data-tile="t1"] h1')?.textContent).toBe(
      "library",
    ),
  );
  expect(shownPages()).toEqual(["university-tab-9"]);
});

it("offers to reopen the last session's Study and Portal pages", async () => {
  localStorage.setItem(
    SESSION_KEY,
    JSON.stringify([
      "https://www.nnn.ed.nico/courses/9",
      "https://auth.zenid.jp",
    ]),
  );
  seed({ tabs: ["new:a"] });
  await act(async () => root.render(<Browser />));
  await settle(() =>
    expect(host.textContent).toContain(
      "1 page was open when you last used the browser.",
    ),
  );
  const reopen = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Reopen",
  )!;
  await act(async () => reopen.click());
  await settle(() =>
    expect(
      calls.filter((c) => c.command === "browser_open").map((c) => c.args.url),
    ).toEqual(["https://www.nnn.ed.nico/courses/9"]),
  );
});

it("imports a page's saved download into Library from the notice", async () => {
  const saved = "Download saved to Downloads/Zenrich";
  tabs = [
    view("https://www.nnn.ed.nico/courses/9", {
      title: "Week 3",
      status: saved,
      download: { id: 7, name: "Week 3 handout.txt" },
    }),
  ];
  active = "university-tab-1";
  seed({ tabs: ["page:university-tab-1"] });
  await act(async () => root.render(<Browser />));
  const importButton = () =>
    [...host.querySelectorAll("button")].find(
      (b) =>
        b.getAttribute("aria-label") ===
        "Import into Library: Week 3 handout.txt",
    );
  await settle(() => expect(importButton()).toBeTruthy());
  await act(async () => importButton()!.click());
  await settle(() =>
    expect(host.textContent).toContain("Text saved to Library."),
  );
  expect(
    calls.find((c) => c.command === "browser_download_read")?.args,
  ).toEqual({
    id: 7,
  });
  const note = (await db.notes.toArray()).find(
    (n) => n.title === "Week 3 handout",
  );
  expect(note?.body).toContain("Week 3 handout text.");
  expect(note?.sourceUrl).toBe("https://www.nnn.ed.nico/courses/9");
  expect(note?.kind).toBe("document");
});

it("explains when a download can no longer be read", async () => {
  tabs = [
    view("https://www.nnn.ed.nico/courses/9", {
      status: "Download saved to Downloads/Zenrich",
      download: { id: 8, name: "slides.pdf" },
    }),
  ];
  active = "university-tab-1";
  seed({ tabs: ["page:university-tab-1"] });
  await act(async () => root.render(<Browser />));
  const importButton = () =>
    [...host.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "Import into Library: slides.pdf",
    );
  await settle(() => expect(importButton()).toBeTruthy());
  await act(async () => importButton()!.click());
  await settle(() =>
    expect(
      host.querySelector('.browser-notice [role="alert"]')?.textContent,
    ).toBe("That download is no longer available. Download it again."),
  );
});

it("offers import only for formats Library can read", () => {
  expect(importableDownload("a.PDF")).toBe(true);
  expect(importableDownload("notes.docx")).toBe(true);
  expect(importableDownload("archive.zip")).toBe(false);
  expect(importableDownload("Download")).toBe(false);
});

const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name,
  );
const savePanel = () => host.querySelector(".browser-side[data-side=save]");
const openSavePanel = async () => {
  await db.notes.clear();
  await db.tasks.clear();
  seed({ tabs: ["page:university-tab-1"] });
  await act(async () => root.render(<Browser />));
  // The browser state is shared between renders: wait for this test's tab.
  await settle(() =>
    expect(
      host.querySelector(".browser-address span")?.getAttribute("title"),
    ).toBe(tabs[0].address),
  );
  await act(async () => button("Save to Library")!.click());
  await settle(() => expect(savePanel()).toBeTruthy());
};

it("saves the selected passage beside the page, with playback and deadline", async () => {
  tabs = [
    view("https://www.nnn.ed.nico/courses/9/chapters/3", { title: "Week 3" }),
  ];
  active = "university-tab-1";
  page = {
    title: "Week 3 reading",
    text: "Spaced practice beats cramming.",
    url: "https://www.nnn.ed.nico/courses/9/chapters/3",
    site: "study",
    mediaTime: 125,
  };
  await openSavePanel();
  expect(button("Save to Library")?.getAttribute("aria-expanded")).toBe("true");
  const date = host.querySelector<HTMLInputElement>("#browser-save-deadline")!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    set.call(date, "2026-12-20");
    date.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Save selected passage")!.click());
  await settle(() =>
    expect(host.textContent).toContain(
      "Passage saved to Library with playback position 2:05, and the deadline was added to your tasks.",
    ),
  );
  expect(calls.find((c) => c.command === "browser_capture")?.args).toEqual({
    label: "university-tab-1",
  });
  const note = (await db.notes.toArray()).find(
    (n) => n.title === "Week 3 reading",
  );
  expect(note?.kind).toBe("capture");
  expect(note?.body).toBe(
    "Spaced practice beats cramming.\n\nPlayback position: 2:05",
  );
  expect(note?.sourceUrl).toBe("https://www.nnn.ed.nico/courses/9/chapters/3");
  const task = (await db.tasks.toArray()).find(
    (t) => t.title === "Week 3 reading",
  );
  expect(task).toMatchObject({
    course: "ZEN Study",
    due: "2026-12-20",
    done: false,
  });
  expect(date.value).toBe("");
  // Escape closes the panel and returns to its toolbar button.
  act(() => {
    savePanel()!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  await settle(() => expect(savePanel()).toBeNull());
  expect(document.activeElement).toBe(button("Save to Library"));
});

it("asks for a selection first, and bookmarks a page without one", async () => {
  tabs = [view("https://portal.zen.ac.jp/uprx/")];
  active = "university-tab-1";
  page = {
    title: "Notices",
    text: "",
    url: "https://portal.zen.ac.jp/uprx/",
    site: "portal",
  };
  await openSavePanel();
  await act(async () => button("Save selected passage")!.click());
  await settle(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Select a passage on the page first, then choose Save selected passage.",
    ),
  );
  expect(await db.notes.count()).toBe(0);
  await act(async () => button("Bookmark this page")!.click());
  await settle(() =>
    expect(host.textContent).toContain("Bookmark saved to Library."),
  );
  const note = (await db.notes.toArray())[0];
  expect(note).toMatchObject({ title: "Notices", body: "", kind: "capture" });
});

it("never saves sign-in pages and shows the desktop app's reason", async () => {
  tabs = [view("https://auth.zenid.jp")];
  active = "university-tab-1";
  await openSavePanel();
  expect(button("Save selected passage")?.disabled).toBe(true);
  expect(button("Bookmark this page")?.disabled).toBe(true);
  expect(host.textContent).toContain("Sign-in pages are never saved.");
  expect(calls.some((c) => c.command === "browser_capture")).toBe(false);

  await act(async () => root.unmount());
  root = createRoot(host);
  tabs = [view("https://www.nnn.ed.nico/home")];
  page = "The page changed while saving. Try again.";
  await openSavePanel();
  await act(async () => button("Bookmark this page")!.click());
  await settle(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "The page changed while saving. Try again.",
    ),
  );
  expect(await db.notes.count()).toBe(0);
});

it("opens a saved chapter with Study beside the page", async () => {
  const { openStudyChapter } = await import("../src/ui/browser-state");
  const chapter = "https://www.nnn.ed.nico/courses/100/chapters/5";
  await act(async () => {
    await openStudyChapter(chapter);
  });
  await act(async () => root.render(<Browser />));
  await settle(() =>
    expect(host.querySelector(".browser-side[data-side=study]")).not.toBeNull(),
  );
  expect(calls.find((c) => c.command === "browser_open")?.args).toEqual({
    url: chapter,
  });
  const toggle = host.querySelector("[aria-label='Study helper']")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  // Auto-study is a primary action in the page toolbar itself, not a menu away.
  const auto = host.querySelector(".browser-toolbar .auto-study")!;
  expect(auto.textContent).toContain("Auto-study");
  expect(auto.className).toContain("primary");
});

it("drops a toolbar error once the tab shows another page", async () => {
  const { refreshBrowser } = await import("../src/ui/browser-state");
  tabs = [view("https://www.nnn.ed.nico/home")];
  active = "university-tab-1";
  seed({ tabs: ["page:university-tab-1"] });
  await act(async () => root.render(<Browser />));
  await settle(() =>
    expect(
      host.querySelector(".browser-address span")?.getAttribute("title"),
    ).toBe(tabs[0].address),
  );
  page = { url: tabs[0].address, title: "ZEN Study" };
  await act(async () => button("Auto-study")!.click());
  const alert = () => host.querySelector('.browser-error[role="alert"]');
  await settle(() => expect(alert()?.textContent).toBeTruthy());

  tabs = [view("https://www.nnn.ed.nico/courses/9/chapters/3")];
  await act(async () => refreshBrowser());
  await settle(() =>
    expect(
      host.querySelector(".browser-address span")?.getAttribute("title"),
    ).toBe(tabs[0].address),
  );
  expect(alert()).toBeNull();
});
