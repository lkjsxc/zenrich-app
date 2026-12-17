// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { defaultSettings } from "../src/core/schema";
import { newRun, type RunRecord } from "../src/study/model";

const mocks = vi.hoisted(() => ({ runs: [] as RunRecord[] }));
vi.mock("dexie-react-hooks", () => ({ useLiveQuery: () => mocks.runs }));
vi.mock("../src/ui/context", () => ({
  useApp: () => ({ settings: defaultSettings, notes: [], run: vi.fn() }),
}));
vi.mock("../src/ui/Connections", () => ({
  Connections: () => null,
  ConnectionSummary: () => null,
}));
vi.mock("../src/ai/credentials", () => ({
  credentials: {
    restore: async () => {},
    subscribe: () => () => {},
    onInvalidate: () => () => {},
    status: () => "No key",
  },
}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement;
let handshakeError = "";
let sent: any[];
beforeEach(() => {
  vi.resetModules();
  mocks.runs = [];
  handshakeError = "";
  sent = [];
  vi.stubGlobal("location", { protocol: "chrome-extension:" });
  vi.stubGlobal("chrome", {
    runtime: {
      id: "zenrich-test",
      connect: () => {
        let receive!: (m: unknown) => void;
        return {
          onMessage: {
            addListener: (fn: typeof receive) => {
              receive = fn;
            },
          },
          onDisconnect: { addListener: () => {} },
          postMessage: (m: any) => {
            sent.push(m);
            queueMicrotask(() =>
              receive({
                type: "reply",
                id: m.id,
                ...(m.type === "hello" && handshakeError
                  ? { error: handshakeError }
                  : { data: {} }),
              }),
            );
          },
        };
      },
    },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render() {
  const { Study } = await import("../src/modules/Study");
  const { prepareStudy } = await import("../src/study/session");
  await act(async () => root.render(<Study />));
  await act(async () => {
    await prepareStudy();
  });
}
const stop = () =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Stop",
  );

it("clears an earlier connection failure when a later handshake succeeds without arming Study", async () => {
  handshakeError = "Could not connect to Study.";
  await render();
  expect(host.textContent).toContain(handshakeError);
  handshakeError = "";
  const { prepareStudy } = await import("../src/study/session");
  await act(async () => {
    await prepareStudy();
  });
  expect(host.textContent).not.toContain("Could not connect to Study.");
  expect(host.textContent).toContain("Ready. Start or resume on ZEN Study.");
  expect(stop()).toBeUndefined();
});

it.each([
  "Version mismatch. Extension 0.6.3; reload this page before starting.",
  "Could not connect to Study.",
])(
  "displays an initial handshake failure before any run is armed: %s",
  async (error) => {
    handshakeError = error;
    await render();
    expect(
      [...host.querySelectorAll('[role="status"]')].some(
        (p) => p.textContent === error,
      ),
    ).toBe(true);
    expect(stop()).toBeUndefined();
  },
);

it.each(["running", "waiting"] as const)(
  "offers Stop for an abandoned %s saved run without an armed session",
  async (status) => {
    const record = newRun({
      course: "/courses/1",
      originChapter: "/courses/1/chapters/1",
      chapters: [],
      scope: "course",
      start: 0,
      quizzes: true,
    });
    record.status = status;
    mocks.runs = [record];
    await render();
    expect(stop()).toBeTruthy();
    await act(async () => stop()!.click());
    expect(sent).toContainEqual(
      expect.objectContaining({ type: "stop", runId: record.id }),
    );
  },
);

it("shows a failed Stop instead of silently succeeding when the broker is unavailable", async () => {
  const record = newRun({
    course: "/courses/1",
    originChapter: "/courses/1/chapters/1",
    chapters: [],
    scope: "course",
    start: 0,
    quizzes: true,
  });
  record.status = "waiting";
  mocks.runs = [record];
  handshakeError = "Reload this page before starting.";
  await render();
  await act(async () => stop()!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    handshakeError,
  );
  expect(sent.some((m) => m.type === "stop")).toBe(false);
});

function lectureRun() {
  const record = newRun({
    course: "/courses/1",
    originChapter: "/courses/1/chapters/1",
    chapters: [],
    scope: "course",
    start: 0,
    quizzes: true,
  });
  record.status = "running";
  record.checkpoint.phase = "solving";
  record.checkpoint.context = {
    status: "preparing",
    sources: [],
    fingerprint: "",
    prompt: "",
  };
  return record;
}

it("keeps lecture preparation, recovery and Stop visible before disclosures", async () => {
  const record = lectureRun();
  record.checkpoint.message = "Transcribing the preceding lecture locally…";
  mocks.runs = [record];
  await render();
  expect(host.querySelector(".material-title .badge")?.textContent).toBe(
    "Preparing lecture materials",
  );
  const progress = host.querySelector('.study-current [role="status"]');
  expect(progress?.textContent).toContain(record.checkpoint.message);
  expect(progress?.closest("details")).toBeNull();
  expect(stop()?.closest("details")).toBeNull();
  expect(host.textContent).toContain("switch tabs or close this workspace");
  expect(host.textContent).toContain(
    "After a browser restart or computer sleep",
  );
  expect(sent.some((m) => ["start", "resume", "solve"].includes(m.type))).toBe(
    false,
  );
});

it("shows context failures as visible alerts with explicit resume guidance", async () => {
  const record = lectureRun();
  record.status = "paused";
  record.checkpoint.context!.status = "error";
  record.checkpoint.context!.error =
    "Lecture attachment is unavailable. Check access and resume.";
  record.checkpoint.message = record.checkpoint.context!.error;
  mocks.runs = [record];
  await render();
  const alert = host.querySelector('.study-current [role="alert"]');
  expect(alert?.textContent).toContain(record.checkpoint.context!.error);
  expect(alert?.textContent).toContain("choose Resume");
  expect(alert?.closest("details")).toBeNull();
});

it("keeps the current Stop confirmation ahead of an older request failure", async () => {
  const record = lectureRun();
  record.status = "stopped";
  record.checkpoint.context!.status = "error";
  record.checkpoint.context!.error = "An earlier attachment failed.";
  record.checkpoint.message = "Stopped. Resume explicitly when ready.";
  mocks.runs = [record];
  await render();
  const feedback = host.querySelector(".study-feedback");
  expect(feedback?.textContent).toContain(record.checkpoint.message);
  expect(feedback?.textContent).not.toContain(record.checkpoint.context!.error);
  expect(feedback?.getAttribute("role")).toBe("status");
  // The previous error remains available with the saved request details.
  expect(host.querySelector(".study-side")?.textContent).toContain(
    record.checkpoint.context!.error,
  );
});

it("retains the complete prepared request and identifiable sources in a keyboard-scrollable preview", async () => {
  const record = lectureRun();
  const prompt =
    "Complete material text. ".repeat(3000) + "FINAL SOURCE REGION";
  record.checkpoint.context = {
    status: "ready",
    fingerprint: "fixture",
    prompt,
    sources: [
      {
        id: "lecture-1",
        title: "Lecture transcript",
        url: "https://example.test/lecture",
      },
      {
        id: "lecture-1-ref0",
        title: "Complete attachment",
        url: "javascript:alert(1)",
      },
    ],
  };
  mocks.runs = [record];
  await render();
  const preview = host.querySelector(
    '[aria-label="Most recent Study request"]',
  );
  expect(preview?.textContent).toBe(prompt);
  expect(preview?.getAttribute("tabindex")).toBe("0");
  const sources = host.querySelector(".study-source-list");
  expect(sources?.textContent).toContain("[S1] Lecture transcript");
  expect(sources?.textContent).toContain("Source ID: lecture-1-ref0");
  expect(sources?.querySelectorAll("a")).toHaveLength(1);
  expect(sources?.querySelector("a")?.href).toBe(
    "https://example.test/lecture",
  );
  expect(host.textContent).toContain(
    prompt.length.toLocaleString() + " characters",
  );
  expect(sent.some((m) => ["start", "resume", "solve"].includes(m.type))).toBe(
    false,
  );
});
