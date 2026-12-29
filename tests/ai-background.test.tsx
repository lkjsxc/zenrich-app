// @vitest-environment jsdom
// An AI request goes on while the student looks at another view: its answer,
// Stop, the time limit and what was typed are there on return.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { defaultSettings, type Note } from "../src/core/schema";
import { AppContext, type AppContextType } from "../src/ui/context";
import { db, newNote } from "../src/core/db";
import { generate } from "../src/ai/providers";
import { Assistant, resetChat } from "../src/modules/Assistant";
import { Library } from "../src/modules/Library";
import { Review } from "../src/modules/Review";
import { setDrafts, show } from "../src/ui/review/model";
import { forgetAi } from "../src/ai/forget";
import { enqueueJob } from "../src/ai/queue";

vi.mock("../src/ai/useChatFocus", () => ({ useChatFocus: () => undefined }));
vi.mock("../src/ai/providers", async (original) => ({
  ...(await original<typeof import("../src/ai/providers")>()),
  generate: vi.fn(),
}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const settings = {
  ...defaultSettings,
  provider: {
    protocol: "openai" as const,
    baseUrl: "https://example.org/v1",
    model: "study-model",
    maxTokens: 1200,
    contextChars: 16000,
    instruction: "",
  },
};
const notes: Note[] = [
  newNote({ id: "a", title: "講演", body: "個性を尊重する。", course: "倫理" }),
  newNote({ id: "b", title: "資料", body: "責任を伴う。", course: "倫理" }),
];
let root: Root, host: HTMLElement, toasts: string[];

// One App-like provider that stays while the view inside it changes.
function render(ui: React.ReactNode, noteId: string | null = null) {
  const value = {
    notes,
    tasks: [],
    cards: [],
    decks: [],
    settings,
    route: "assistant",
    query: "",
    setQuery() {},
    noteId,
    openNote() {},
    openInLibrary() {},
    go() {},
    notify: (t: string) => toasts.push(t),
    run: async (fn: () => Promise<unknown>, success?: string) => {
      try {
        await fn();
        if (success) toasts.push(success);
        return true;
      } catch (e) {
        toasts.push((e as Error).message);
        return false;
      }
    },
  } as unknown as AppContextType;
  return act(async () =>
    root.render(<AppContext.Provider value={value}>{ui}</AppContext.Provider>),
  );
}
const leave = async () => {
  await render(<p>Another view</p>);
  expect(host.textContent).toBe("Another view");
};
const q = (s: string) => host.querySelector(s);
const button = (label: string, scope: ParentNode = host) =>
  [...scope.querySelectorAll("button")].find(
    (b) =>
      b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  ) as HTMLButtonElement | undefined;
const click = async (el: Element | undefined | null) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
};
const openSummaries = async () => {
  await click(button("Assistant options"));
  await click(button("Summarize pages"));
};
const source = (title: string) =>
  [...host.querySelectorAll(".source-row")]
    .find((r) => r.textContent?.includes(title))!
    .querySelector("input")!;
async function type(value: string) {
  await act(async () => {
    const box = q(".chat-composer textarea") as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const settle = () => act(() => new Promise((r) => setTimeout(r, 60)));

/** The next generate() call, answered by the test. */
function pending() {
  let answer!: (text: string) => void;
  const seen = {} as { signal: AbortSignal };
  vi.mocked(generate).mockImplementationOnce(
    (_p, _prompt, signal) =>
      new Promise((resolve, reject) => {
        seen.signal = signal;
        answer = resolve;
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  return { answer: (t: string) => act(async () => answer(t)), seen };
}

// The chat streams over fetch: a response written frame by frame.
const encoder = new TextEncoder();
function stream() {
  let c!: ReadableStreamDefaultController<Uint8Array>;
  let signal: AbortSignal | undefined;
  const body = new ReadableStream<Uint8Array>({ start: (x) => void (c = x) });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      signal?.addEventListener("abort", () => {
        try {
          c.error(signal!.reason);
        } catch {}
      });
      return new Response(body, {
        headers: { "Content-Type": "text/event-stream" },
      });
    }),
  );
  const frame = (delta: unknown, finish: string | null = null) =>
    c.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`,
      ),
    );
  return {
    text: (content: string) => frame({ content }),
    end: () => {
      frame({}, "stop");
      c.enqueue(encoder.encode("data: [DONE]\n\n"));
      c.close();
    },
    aborted: () => signal?.aborted,
  };
}

beforeEach(async () => {
  localStorage.clear();
  vi.mocked(generate).mockReset();
  await db.delete();
  await db.open();
  forgetAi();
  toasts = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  forgetAi();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("finishes a chat answer while another view is open", async () => {
  const s = stream();
  await render(<Assistant />);
  await type("A question");
  await click(button("Send"));
  s.text("The first half, ");
  await vi.waitFor(() => expect(host.textContent).toContain("The first half"));
  await type("not sent yet");

  await leave();
  s.text("and the second half.");
  await settle();
  expect(s.aborted()).toBeFalsy();

  // Back while it is still running: everything so far, Stop and the draft.
  await render(<Assistant />);
  expect(host.textContent).toContain("The first half, and the second half.");
  expect(button("Stop")).toBeTruthy();
  expect((q(".chat-composer textarea") as HTMLTextAreaElement).value).toBe(
    "not sent yet",
  );

  // And it can finish with nobody looking.
  await leave();
  s.end();
  await settle();
  await render(<Assistant />);
  expect(q(".chat-bubble.rich")?.textContent).toContain(
    "The first half, and the second half.",
  );
  expect(button("Stop")).toBeUndefined();
  expect(host.textContent).not.toContain("Stopped.");
});

it("counts the whole time and can still stop the answer after a return", async () => {
  const s = stream();
  await render(<Assistant />);
  await type("A question");
  await click(button("Send"));
  s.text("Half");
  await vi.waitFor(() => expect(host.textContent).toContain("Half"));
  await leave();
  const now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now + 65_000);
  await render(<Assistant />);
  expect(q(".chat-status")?.textContent).toMatch(/1:0\d/);
  vi.mocked(Date.now).mockRestore();
  await click(button("Stop"));
  await settle();
  expect(host.textContent).toContain("Stopped.");
  expect(button("Stop")).toBeUndefined();
});

it("keeps the time limit while another view is open", async () => {
  const p = pending();
  await db.notes.add(notes[0]);
  await render(<Library />, "a");
  await click(button("Summarize"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await click(button("Summarize", q(".page-summary")!));
  await leave();
  await act(async () => vi.advanceTimersByTime(119_000));
  expect(p.seen.signal.aborted).toBe(false);
  await act(async () => vi.advanceTimersByTime(2_000));
  expect(p.seen.signal.aborted).toBe(true);
  vi.useRealTimers();
  await vi.waitFor(() =>
    expect(toasts).toContain(
      "No answer after 2 minutes. Try a shorter length or fewer pages.",
    ),
  );
});

it("finishes the Assistant's summary and keeps the chosen sources", async () => {
  const p = pending();
  await render(<Assistant />);
  await openSummaries();
  await click(source("講演"));
  await click(button("Summarize", q(".summary-form")!));
  await leave();
  await render(<Assistant />);
  expect(button("Cancel")).toBeTruthy();
  expect(source("講演").checked).toBe(true);
  expect(source("資料").checked).toBe(false);
  await leave();
  await p.answer("個性の要約 [S1]");
  await render(<Assistant />);
  expect(q('[aria-label="Summary"] .answer-text')?.textContent).toBe(
    "個性の要約 [S1]",
  );
});

it("finishes a page's summary, on that page only, until it is closed", async () => {
  const p = pending();
  await db.notes.bulkAdd(notes);
  await render(<Library />, "a");
  await click(button("Summarize"));
  await click(button("Summarize", q(".page-summary")!));
  await render(<Library />, "b");
  await p.answer("個性の要約 [S1]");
  expect(q(".page-summary")).toBeNull();
  await render(<Library />, "a");
  expect(q(".page-summary .answer-text")?.textContent).toBe("個性の要約 [S1]");
  await click(button("Close summary"));
  await leave();
  await render(<Library />, "a");
  expect(q(".page-summary")).toBeNull();
  await click(button("Summarize"));
  expect(q(".page-summary .answer-text")).toBeNull();
});

it("finishes making cards and keeps the chosen pages", async () => {
  const p = pending();
  setDrafts([]);
  show({ kind: "generate", deck: undefined, back: "decks" });
  await render(<Review />);
  await click(source("講演"));
  await click(button("Make cards"));
  await leave();
  await render(<Review />);
  expect(button("Cancel")).toBeTruthy();
  expect(source("講演").checked).toBe(true);
  await leave();
  await p.answer(
    JSON.stringify({
      cards: [
        { front: "何を尊重する？", back: "個性", source: "S1", quote: "個性" },
      ],
    }),
  );
  await render(<Review />);
  expect(q("#drafts-heading")?.textContent).toBe("1 suggested card");
});

it("keeps suggestions not yet added when more cards are made", async () => {
  const cards = (front: string, back: string) =>
    JSON.stringify({ cards: [{ front, back, source: "S1", quote: back }] });
  const questions = () =>
    [
      ...host.querySelectorAll<HTMLTextAreaElement>('[aria-label^="Question"]'),
    ].map((box) => box.value);
  setDrafts([]);
  show({ kind: "generate", deck: undefined, back: "decks" });
  await render(<Review />);
  await click(source("講演"));
  const first = pending();
  await click(button("Make cards"));
  await first.answer(cards("何を尊重する？", "個性"));
  expect(questions()).toEqual(["何を尊重する？"]);

  await click(source("講演"));
  await click(source("資料"));
  const second = pending();
  await click(button("Make cards"));
  await leave();
  await second.answer(cards("何を伴う？", "責任"));
  await render(<Review />);
  expect(questions()).toEqual(["何を尊重する？", "何を伴う？"]);
  await click(button("Add 2 cards"));
  await vi.waitFor(async () => expect(await db.cards.count()).toBe(2));
  await settle();
  show({ kind: "generate", deck: undefined, back: "decks" });
  await render(<Review />);
  expect(questions()).toEqual([]);
});

it("stops and forgets everything when the data is erased", async () => {
  const p = pending();
  await render(<Assistant />);
  await type("private draft");
  await openSummaries();
  await click(source("講演"));
  await click(button("Summarize", q(".summary-form")!));
  await leave();
  await act(async () => forgetAi());
  expect(p.seen.signal.aborted).toBe(true);
  await settle();
  await render(<Assistant />);
  expect((q(".chat-composer textarea") as HTMLTextAreaElement).value).toBe("");
  await openSummaries();
  expect(source("講演").checked).toBe(false);
  expect(button("Cancel")).toBeUndefined();
  expect(q(".answer-text")).toBeNull();
});

it("waits behind another request, says so, and then answers", async () => {
  let done!: () => void;
  const other = enqueueJob(
    { key: "quiz", kind: "quiz", lane: "online" },
    new AbortController().signal,
    () => new Promise<void>((r) => (done = r)),
  );
  const { answer } = pending();
  await render(<Assistant />);
  await openSummaries();
  await click(source("講演"));
  await click(button("Summarize"));
  expect(host.textContent).toContain("Queued, 1 ahead: a Study quiz");
  expect(button("Cancel")).toBeTruthy();
  expect(toasts).toEqual([]);
  await act(async () => done());
  await other;
  await settle();
  expect(host.textContent).not.toContain("Queued");
  await answer("要点 [S1]");
  await settle();
  expect(host.textContent).toContain("要点 [S1]");
});
