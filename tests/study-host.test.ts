import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  ensureStudyRuntime,
  protectStudyTab,
  releaseStudyTab,
  installNativeRelay,
} from "../companion/study-host";
let session: Record<string, unknown>;
let update: ReturnType<typeof vi.fn>;
let create: ReturnType<typeof vi.fn>;
let listeners: ((port: any) => void)[];
let native: ReturnType<typeof vi.fn>;
beforeEach(() => {
  session = {};
  listeners = [];
  update = vi.fn(async () => ({}));
  create = vi.fn(async () => {});
  native = vi.fn();
  vi.stubGlobal("chrome", {
    runtime: {
      id: "extension",
      getURL: (path: string) => `chrome-extension://extension/${path}`,
      connectNative: native,
      onConnect: {
        addListener: (fn: (port: any) => void) => listeners.push(fn),
      },
    },
    storage: {
      session: {
        get: async () => session,
        set: async (value: object) => {
          Object.assign(session, value);
        },
        remove: async (key: string) => {
          delete session[key];
        },
      },
    },
    tabs: { get: async () => ({ autoDiscardable: true }), update },
    offscreen: {
      hasDocument: async () => false,
      createDocument: create,
      Reason: { DOM_PARSER: "DOM_PARSER", WORKERS: "WORKERS", BLOBS: "BLOBS" },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());
it("creates only one offscreen document for simultaneous prepare requests", async () => {
  await Promise.all([ensureStudyRuntime(), ensureStudyRuntime()]);
  expect(create).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "workspace/study-runtime.html",
      reasons: ["DOM_PARSER", "WORKERS", "BLOBS"],
    }),
  );
});
it("protects only the active tab and restores its original discard behavior", async () => {
  await protectStudyTab(7);
  await protectStudyTab(7);
  expect(update).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenLastCalledWith(7, { autoDiscardable: false });
  await protectStudyTab(8);
  expect(update.mock.calls).toContainEqual([7, { autoDiscardable: true }]);
  await releaseStudyTab();
  expect(update).toHaveBeenLastCalledWith(8, { autoDiscardable: true });
  expect(session).toEqual({});
});
it("never opens native messaging for a university page or workspace view", () => {
  installNativeRelay();
  for (const url of [
    "https://www.nnn.ed.nico/courses/1",
    "chrome-extension://extension/workspace/index.html",
    "chrome-extension://other/workspace/study-runtime.html",
  ]) {
    const port = {
      name: "zenrich.archive.native",
      sender: { id: "extension", url },
      disconnect: vi.fn(),
    };
    listeners[0](port);
    expect(port.disconnect).toHaveBeenCalledOnce();
  }
  expect(native).not.toHaveBeenCalled();
});
