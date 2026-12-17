import { afterEach, expect, it, vi } from "vitest";
import { LocalArchive } from "../src/archive/native";
afterEach(() => vi.unstubAllGlobals());
it("uses the background relay and cancels a pending helper call immediately on close", async () => {
  const listeners: ((m: any) => void)[] = [];
  const disconnect = vi.fn();
  const connectNative = vi.fn();
  const connect = vi.fn(() => ({
    onMessage: { addListener: (fn: (m: any) => void) => listeners.push(fn) },
    onDisconnect: { addListener: () => {} },
    disconnect,
    postMessage: (m: any) => {
      if (m.method === "hello")
        queueMicrotask(() =>
          listeners.forEach((fn) => fn({ id: m.id, result: { protocol: 1 } })),
        );
    },
  }));
  vi.stubGlobal("location", {
    protocol: "chrome-extension:",
    pathname: "/workspace/study-runtime.html",
  });
  vi.stubGlobal("chrome", { runtime: { connect, connectNative } });
  const local = new LocalArchive();
  await local.connect();
  expect(connect).toHaveBeenCalledWith({ name: "zenrich.archive.native" });
  expect(connectNative).not.toHaveBeenCalled();
  const pending = local.call("prepare", {});
  const rejected = expect(pending).rejects.toThrow("stopped");
  local.close();
  await rejected;
  expect(disconnect).toHaveBeenCalledOnce();
});
