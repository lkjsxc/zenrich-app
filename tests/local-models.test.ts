import { it, expect, vi, afterEach } from "vitest";
import { connect } from "../src/ai/agent/transport";
import { localProvider } from "../src/ai/local";
import {
  download,
  localModels,
  refreshModels,
  remove,
  select,
} from "../src/ai/local-models";
import { rememberModel, defaultModelId } from "../src/ai/local-selection";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(() => {
  rememberModel(defaultModelId);
  vi.unstubAllGlobals();
  invoke.mockReset();
});
it("switches models for the next conversation without redirecting a pending tool round", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
  const id = "qwen4-iq2";
  let ready = false;
  const sent: string[] = [];
  invoke.mockImplementation(async (_, { method, params }) => {
    if (method === "ai-models")
      return {
        machine: {},
        models: [
          { id, downloadBytes: 20, state: { at: ready ? "ready" : "absent" } },
          { id: defaultModelId, state: { at: "ready" } },
        ],
      };
    if (method === "ai-info") return { state: "ready" };
    if (method === "ai-generate") {
      sent.push(params.model ?? defaultModelId);
      return {
        state: "done",
        result: {
          message: { role: "assistant", content: "text" },
          finish_reason: "stop",
        },
      };
    }
    expect(params.model).toBe(id);
    ready = method === "ai-prepare";
    return { state: "done", result: { state: ready ? "ready" : "missing" } };
  });
  await refreshModels();
  const old = connect(
    localProvider,
    "instruction",
    new AbortController().signal,
  );
  await download(id);
  expect(localModels().models[0].state.at).toBe("ready");
  await select(id);
  await old.request([], false, () => {});
  const next = connect(
    localProvider,
    "instruction",
    new AbortController().signal,
  );
  await next.request([], false, () => {});
  expect(sent).toEqual([defaultModelId, id]);
  await remove(id);
  expect(localModels().models[0].state.at).toBe("absent");
});
it("keeps answering during preparation of another model", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
  const { prepareLocal, generateLocal } = await import("../src/ai/local");
  let release!: () => void;
  const preparing = new Promise<void>((r) => {
    release = r;
  });
  const calls: string[] = [];
  invoke.mockImplementation(async (_, { method }) => {
    calls.push(method);
    if (method === "ai-prepare") await preparing;
    return {
      state: "done",
      result: method === "ai-prepare" ? { state: "ready" } : "ok",
    };
  });
  const c = new AbortController();
  const download = prepareLocal(c.signal, undefined, false, "qwen4-ja");
  const reply = generateLocal("system", "prompt", 100, c.signal);
  try {
    await vi.waitFor(() => expect(calls).toContain("ai-generate"), {
      timeout: 200,
    });
  } finally {
    release();
    await download;
  }
  expect(await reply).toBe("ok");
});
