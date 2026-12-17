import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../companion/study-broker", () => ({ installStudyBroker: vi.fn() }));
vi.mock("../companion/study-host", () => ({
  ensureStudyRuntime: vi.fn(),
  closeStudyRuntime: vi.fn(),
  protectStudyTab: vi.fn(),
  releaseStudyTab: vi.fn(),
  installNativeRelay: vi.fn(),
}));
let listeners: ((message: any, sender: any, reply: any) => unknown)[];
let create: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  vi.resetModules();
  listeners = [];
  create = vi.fn(async () => ({ id: 10 }));
  vi.stubGlobal("chrome", {
    runtime: {
      id: "extension",
      getURL: (path: string) => `chrome-extension://extension/${path}`,
      onMessage: {
        addListener: (fn: (typeof listeners)[number]) => listeners.push(fn),
      },
    },
    tabs: { create },
  });
  await import("../companion/background");
});
afterEach(() => vi.unstubAllGlobals());
it("opens the private workspace from an authorized Study content script at a fixed destination", async () => {
  const reply = vi.fn();
  expect(
    listeners[0](
      { type: "zenrich.open-workspace", url: "https://untrusted.example/" },
      { id: "extension", url: "https://www.nnn.ed.nico/courses/1" },
      reply,
    ),
  ).toBe(true);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
  expect(create).toHaveBeenCalledWith({
    url: "chrome-extension://extension/workspace/index.html#/study",
  });
});
it("does not open a workspace on requests from unrelated sites or another extension", () => {
  for (const sender of [
    { id: "other", url: "https://www.nnn.ed.nico/courses/1" },
    { id: "extension", url: "https://untrusted.example/" },
    { id: "extension", url: "http://www.nnn.ed.nico/courses/1" },
    { id: "extension", url: "https://www.nnn.ed.nico.evil.example/" },
  ])
    listeners[0]({ type: "zenrich.open-workspace" }, sender, vi.fn());
  expect(create).not.toHaveBeenCalled();
});
it("reports failure if the browser cannot open the workspace", async () => {
  create.mockRejectedValueOnce(new Error("Unavailable"));
  const reply = vi.fn();
  listeners[0](
    { type: "zenrich.open-workspace" },
    { id: "extension", url: "https://portal.zen.ac.jp/" },
    reply,
  );
  await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: false }));
});
