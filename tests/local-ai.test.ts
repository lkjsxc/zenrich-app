import { afterEach, expect, it, vi } from "vitest";
import { localProvider, localStatus, prepareLocal } from "../src/ai/local";
import { generate, providerRequest } from "../src/ai/providers";
import { credentials } from "../src/ai/credentials";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  invoke.mockReset();
});

function desktop() {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  vi.stubGlobal("fetch", vi.fn());
}

it("does not start a download when checking support", async () => {
  expect((await localStatus()).state).toBe("unsupported");
  desktop();
  invoke.mockResolvedValue({ state: "missing" });
  expect((await localStatus()).state).toBe("missing");
  expect(invoke).toHaveBeenCalledExactlyOnceWith("desktop_local_ai", {
    method: "ai-info",
    params: {},
  });
});

it("reports setup progress and cancels the same operation", async () => {
  desktop();
  const controller = new AbortController();
  const progress = {
    state: "downloading",
    asset: "model",
    bytes: 1,
    total: 100,
    model: localProvider.model,
  };
  invoke
    .mockResolvedValueOnce({ state: "running", progress })
    .mockResolvedValueOnce({});
  const update = vi.fn(() => controller.abort());
  await expect(prepareLocal(controller.signal, update)).rejects.toThrow();
  expect(update).toHaveBeenCalledWith(progress);
  const [{ 1: start }, { 1: cancel }] = invoke.mock.calls;
  expect(start.method).toBe("ai-prepare");
  expect(cancel).toEqual({
    method: "cancel",
    params: { job: start.params.job },
  });
});

it("keeps the local prompt and system instruction off HTTP and out of key handling", async () => {
  desktop();
  const key = vi.spyOn(credentials, "key");
  invoke
    .mockResolvedValueOnce({ state: "running" })
    .mockResolvedValueOnce({ state: "done", result: "answer" });
  expect(
    await generate(
      localProvider,
      "lecture",
      new AbortController().signal,
      "instructions",
      "unused",
    ),
  ).toBe("answer");
  expect(key).not.toHaveBeenCalled();
  expect(invoke.mock.calls[0][1]).toEqual({
    method: "ai-generate",
    params: {
      job: expect.any(String),
      prompt: "lecture",
      system: "instructions",
      maxTokens: localProvider.maxTokens,
    },
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(() => providerRequest(localProvider, "lecture", "unused")).toThrow();
});

it("never forwards a local request after native failure", async () => {
  desktop();
  invoke.mockRejectedValue(new Error("missing helper"));
  await expect(
    generate(localProvider, "lecture", new AbortController().signal),
  ).rejects.toThrow("missing helper");
  expect(fetch).not.toHaveBeenCalled();
});
