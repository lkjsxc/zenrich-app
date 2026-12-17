import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db, newNote, resetWorkspaceData } from "../src/core/db";
import { testLocks } from "./helpers/locks";

type Listener = (
  message: unknown,
  sender: unknown,
  reply: (value: any) => void,
) => unknown;
let listeners: Listener[];
beforeEach(async () => {
  vi.resetModules();
  listeners = [];
  vi.stubGlobal("navigator", { locks: testLocks() });
  vi.stubGlobal("chrome", {
    runtime: {
      id: "zenrich-test",
      onConnect: { addListener() {} },
      onMessage: {
        addListener: (listener: Listener) => listeners.push(listener),
      },
    },
  });
  await db.transaction("rw", db.tables, async () => {
    for (const table of db.tables) await table.clear();
  });
  await import("../companion/background");
});
afterEach(async () => {
  const { db: backgroundDb } = await import("../src/core/db");
  backgroundDb.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function capture() {
  return new Promise<any>((resolve) => {
    const handled = listeners[0](
      {
        type: "zenrich.capture",
        capture: {
          format: "zenrich-capture",
          version: 1,
          title: "Capture",
          text: "Text",
          url: "https://portal.zen.ac.jp/",
          capturedAt: 1,
          site: "portal",
          deadline: "2026-11-15",
        },
      },
      { id: "zenrich-test", url: "https://portal.zen.ac.jp/" },
      resolve,
    );
    expect(handled).toBe(true);
  });
}

it("rejects a background capture during erasure without saving its note or deadline", async () => {
  await db.notes.add(newNote());
  const clear = db.notes.clear.bind(db.notes);
  let reply: Promise<any> | undefined;
  vi.spyOn(db.notes, "clear").mockImplementation(() => {
    reply = capture();
    return clear();
  });
  await resetWorkspaceData();
  expect(await reply).toMatchObject({ ok: false });
  expect(await db.notes.count()).toBe(0);
  expect(await db.tasks.count()).toBe(0);
});

it("holds the capture lock through commit and releases it afterward", async () => {
  const { db: backgroundDb } = await import("../src/core/db");
  const add = backgroundDb.notes.add.bind(backgroundDb.notes);
  let refusal: Promise<unknown> | undefined;
  vi.spyOn(backgroundDb.notes, "add").mockImplementation((...args) => {
    refusal = expect(
      Dexie.ignoreTransaction(() => resetWorkspaceData()),
    ).rejects.toThrow("Wait for imports");
    return add(...args);
  });
  expect(await capture()).toEqual({ ok: true });
  expect(refusal).toBeDefined();
  await refusal;
  expect(await db.notes.count()).toBe(1);
  expect(await db.tasks.count()).toBe(1);
  await resetWorkspaceData();
  expect(await db.notes.count()).toBe(0);
  expect(await db.tasks.count()).toBe(0);
});
