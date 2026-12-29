// @vitest-environment jsdom
// Settings: the models that can answer on this computer, in plain words.
import { afterEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LocalModels } from "../src/ui/LocalModels";
import { defaultModelId, selectedModelId } from "../src/ai/local-selection";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const GIB = 1024 ** 3;
let root: Root;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

it("shows size and memory in plain words, warns, and uses a model once it is downloaded", async () => {
  (window as any).__TAURI_INTERNALS__ = {};
  const ready = new Set([defaultModelId]);
  const model = (id: string, gb: number, gib: number, fit: string) => ({
    id,
    base: id,
    quant: "Q4",
    downloadBytes: gb * 1e9,
    memoryBytes: gib * GIB,
    licence: "Apache-2.0",
    sourceUrl: "https://huggingface.co/x",
    isDefault: id === defaultModelId,
    state: { at: ready.has(id) ? "ready" : "absent" },
    fit,
  });
  invoke.mockImplementation(async (_: string, { method, params }: any) => {
    if (method === "ai-models")
      return {
        machine: { ramBytes: 16 * GIB, freeDiskBytes: 30e9 },
        models: [
          model(defaultModelId, 5.1, 8, "good"),
          model("qwen35-4b", 2.7, 6, "good"),
          model("qwen4-iq2", 24.5, 28, "too-big"),
          model("qwen4-q4", 35.2, 40, "too-big"),
        ],
      };
    if (method === "ai-prepare") {
      ready.add(params.model);
      return { state: "done", result: { state: "ready" } };
    }
    return { state: "ready" };
  });
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<LocalModels told={false} />));
  const row = (name: string) =>
    [...host.querySelectorAll("li")].find(
      (li) => li.querySelector("strong")?.textContent === name,
    )!;
  expect(row("Qwen3.5 4B").textContent).toContain(
    "2.7 GB download · for a computer with 16 GB of memory or more",
  );
  const compact = row("Qwen4 35B A3B, compact");
  expect(compact.textContent).toContain("32 GB of memory or more");
  expect(compact.textContent).toContain("This computer has 16 GB of memory");
  expect(compact.querySelector("button")!.disabled).toBe(false);
  const large = row("Qwen4 35B A3B");
  expect(large.textContent).toContain("Not enough free disk space: 30.0 GB");
  expect(large.querySelector("button")!.disabled).toBe(true);

  expect(row("Qwen3.5 4B").querySelector("input")!.disabled).toBe(true);
  await act(async () => row("Qwen3.5 4B").querySelector("button")!.click());
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(selectedModelId()).toBe("qwen35-4b");
  expect(row("Qwen3.5 4B").textContent).toContain("In use");
});
