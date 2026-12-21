// @vitest-environment jsdom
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
import { Lectures } from "../src/modules/Lectures";
import { ArchiveBrowse } from "../src/modules/ArchiveBrowse";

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
  newNote({
    id: "a",
    title: "講演",
    body: "他人の個性を尊重する。",
    course: "倫理",
  }),
  newNote({
    id: "b",
    title: "資料",
    body: "金力には責任を伴う。",
    course: "倫理",
  }),
  newNote({ id: "e", title: "Empty page", body: "" }),
];
let root: Root, host: HTMLElement, toasts: string[], went: string[];

function render(
  ui: React.ReactNode,
  noteId: string | null = null,
  pages: Note[] = notes,
) {
  const value: AppContextType = {
    notes: pages,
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
    go: (r) => went.push(r),
    notify: (t) => toasts.push(t),
    run: async (fn, success) => {
      try {
        await fn();
        if (success) toasts.push(success);
        return true;
      } catch (e) {
        toasts.push((e as Error).message);
        return false;
      }
    },
  };
  return act(async () =>
    root.render(<AppContext.Provider value={value}>{ui}</AppContext.Provider>),
  );
}
const button = (label: string, scope: ParentNode = host) =>
  [...scope.querySelectorAll("button")].find(
    (b) =>
      b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  ) as HTMLButtonElement | undefined;
const click = async (el: Element | undefined | null) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
};
const status = () => host.querySelector('[role="status"]')?.textContent;
const request = () =>
  host.querySelector('[aria-label="Complete AI request"]')?.textContent ?? "";

beforeEach(async () => {
  localStorage.clear();
  vi.mocked(generate).mockReset();
  await db.delete();
  await db.open();
  toasts = [];
  went = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("summarizes the selected sources in the Assistant and saves the summary", async () => {
  resetChat();
  await render(<Assistant />);
  await click(button("Summarize"));
  expect(
    button("Summarize", host.querySelector(".summary-form")!)!.disabled,
  ).toBe(true);
  expect(status()).toBe("Pick at least one source to summarize.");
  for (const id of ["a", "b"]) {
    const box = [...host.querySelectorAll(".source-row")]
      .find((r) =>
        r.textContent?.includes(notes.find((n) => n.id === id)!.title),
      )!
      .querySelector("input")!;
    await click(box);
  }
  await click(button("Short"));
  await click(button("日本語"));
  expect(request()).toContain("Japanese in at most 400 characters");
  expect(request()).toContain("[S2] 資料\n金力には責任を伴う。");
  expect(JSON.parse(localStorage.getItem("zenrich-summary")!)).toEqual({
    length: "short",
    language: "Japanese",
  });
  vi.mocked(generate).mockResolvedValueOnce("個性と責任 [S1] [S2]");
  await click(button("Summarize", host.querySelector(".summary-form")!));
  await vi.waitFor(() =>
    expect(
      host.querySelector('[aria-label="Summary"] .answer-text')?.textContent,
    ).toBe("個性と責任 [S1] [S2]"),
  );
  expect(generate).toHaveBeenCalledExactlyOnceWith(
    settings.provider,
    expect.stringContaining("Summarize the main points in Japanese"),
    expect.any(AbortSignal),
  );
  expect(host.querySelector(".answer-sources")?.textContent).toBe(
    "[S1] 講演[S2] 資料",
  );
  await click(button("Save as a page"));
  await vi.waitFor(() => expect(toasts).toContain("Saved to Library."));
  const [saved] = await db.notes.toArray();
  expect(saved).toMatchObject({
    title: "Summary: 講演 and 1 more",
    course: "倫理",
  });
  expect(saved.body).toBe(
    "個性と責任 [S1] [S2]\n\nSources:\n[S1] 講演\n[S2] 資料\n\nGenerated with study-model. Verify against the originals.",
  );
});

it("chats without picking sources: matching pages are attached automatically", async () => {
  await render(<Assistant />);
  const send = () => button("Send")!;
  expect(send().disabled).toBe(true);
  await act(async () => {
    const box = host.querySelector("textarea")!;
    const set = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    set.call(box, "個性の尊重とは？");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(send().disabled).toBe(false);
  vi.mocked(generate).mockResolvedValueOnce(
    "他人の個性を尊重することです [S1]。",
  );
  await click(send());
  await vi.waitFor(() =>
    expect(
      host.querySelector(".chat-message.assistant .chat-bubble")?.textContent,
    ).toBe("他人の個性を尊重することです [S1]。"),
  );
  const [, prompt, , instruction] = vi.mocked(generate).mock.calls[0];
  expect(prompt).toContain("Student's new message:\n個性の尊重とは？");
  // The matching page was found and sent without any selection.
  expect(prompt).toContain("[S1] 講演");
  expect(prompt).toContain("他人の個性を尊重する。");
  expect(instruction).toContain("You are chatting with the student.");
  expect(host.querySelector(".chat-message.user")?.textContent).toBe(
    "個性の尊重とは？",
  );
  expect(host.querySelector(".chat-steps summary")?.textContent).toContain(
    "How Zenrich answered",
  );
  // A follow-up carries the conversation.
  await act(async () => {
    const box = host.querySelector("textarea")!;
    const set = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    set.call(box, "もっと詳しく");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  vi.mocked(generate).mockResolvedValueOnce("詳しく。");
  await click(send());
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
  expect(vi.mocked(generate).mock.calls[1][1]).toContain(
    "Conversation so far:\nStudent: 個性の尊重とは？\nAssistant: 他人の個性を尊重することです [S1]。",
  );
  await click(button("New chat"));
  expect(host.querySelector(".chat-message")).toBeNull();
});

it("summarizes the open Library page in place, and Cancel stops it", async () => {
  await db.notes.add(notes[0]);
  await render(<Library />, "a");
  const toggle = button("Summarize")!;
  await click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const box = host.querySelector(".page-summary")!;
  expect(status()).toBe(
    "Asks for at most 1,200 characters, citations included.",
  );
  expect(request()).toContain("[S1] 講演\n他人の個性を尊重する。");
  vi.mocked(generate).mockImplementationOnce(
    (_p, _prompt, signal) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
  );
  await click(button("Summarize", box));
  expect(button("Close summary")!.disabled).toBe(true);
  await click(button("Cancel", box));
  await vi.waitFor(() =>
    expect(toasts).toContain("Stopped. Nothing was saved."),
  );
  vi.mocked(generate).mockResolvedValueOnce("個性の尊重 [S1]");
  await click(button("Summarize", box));
  await vi.waitFor(() =>
    expect(box.querySelector(".answer-text")?.textContent).toBe(
      "個性の尊重 [S1]",
    ),
  );
  await click(button("Close summary"));
  expect(host.querySelector(".page-summary")).toBeNull();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});

it("explains an empty page instead of sending it", async () => {
  await db.notes.add(notes[2]);
  await render(<Library />, "e");
  await click(button("Summarize"));
  const box = host.querySelector(".page-summary")!;
  expect(button("Summarize", box)!.disabled).toBe(true);
  expect(box.querySelector('[role="status"]')?.textContent).toBe(
    "This page needs text to summarize.",
  );
  expect(box.querySelector('[role="alert"]')).toBeNull();
});

it("makes cards from the open page: Review opens with it chosen", async () => {
  await db.notes.add(notes[0]);
  await render(<Library />, "a");
  await click(button("Make cards"));
  await vi.waitFor(() => expect(went).toEqual(["review"]));
  await render(<Review />);
  const rows = host.querySelectorAll<HTMLInputElement>(".source-row input");
  expect([...rows].map((r) => r.checked)).toEqual([true, false]);
  expect(button("Back to page")).toBeTruthy();
});

it("offers no cards from an empty page", async () => {
  await db.notes.add(notes[2]);
  await render(<Library />, "e");
  expect(button("Make cards")!.disabled).toBe(true);
});

// A recording and its transcript, finished or still in progress.
async function lecture(complete: boolean) {
  const audio = newNote({
    id: "rec",
    title: "Week 6.m4a",
    kind: "lecture",
    mediaId: "m",
  });
  const transcript = newNote({
    id: "t",
    title: "Week 6 transcript",
    body: "参与観察とは日常に加わりながら記録すること。",
    course: "人類学",
    kind: "transcript",
  });
  await db.notes.bulkAdd([audio, transcript]);
  // The audio player needs the recording; its bytes do not matter here.
  URL.createObjectURL ??= () => "blob:recording";
  URL.revokeObjectURL ??= () => {};
  await db.media.add({
    id: "m",
    name: audio.title,
    type: "audio/mp4",
    blob: new Blob([new Uint8Array(16)], { type: "audio/mp4" }),
  });
  await db.transcriptionJobs.add({
    audioId: audio.id,
    mediaId: "m",
    transcriptId: transcript.id,
    baseUrl: "http://127.0.0.1:8178/v1",
    model: "whisper",
    nextSeconds: complete ? 60 : 30,
    duration: 60,
    complete,
  });
  await render(<Lectures />, null, [audio, transcript]);
  await vi.waitFor(() =>
    expect(host.querySelector(".transcript-preview")).toBeTruthy(),
  );
}

it("summarizes a finished transcript in Lectures and saves it to its course", async () => {
  await lecture(true);
  const preview = host.querySelector(".transcript-preview")!;
  await click(button("Summarize", preview));
  const box = host.querySelector(".page-summary")!;
  expect(box.querySelector("h2")?.textContent).toBe(
    "Summarize this transcript",
  );
  expect(request()).toContain(
    "[S1] Week 6 transcript\n参与観察とは日常に加わりながら記録すること。",
  );
  vi.mocked(generate).mockResolvedValueOnce("参与観察の要点 [S1]");
  await click(button("Summarize", box));
  await vi.waitFor(() =>
    expect(box.querySelector(".answer-text")?.textContent).toBe(
      "参与観察の要点 [S1]",
    ),
  );
  await click(button("Save as a page", box));
  await vi.waitFor(() => expect(toasts).toContain("Saved to Library."));
  expect(
    (await db.notes.toArray()).find(
      (n) => n.title === "Summary: Week 6 transcript",
    ),
  ).toMatchObject({ course: "人類学" });
});

it("waits for the transcript to finish before offering a summary", async () => {
  await lecture(false);
  const toggle = button(
    "Summarize",
    host.querySelector(".transcript-preview")!,
  )!;
  expect(toggle.disabled).toBe(true);
  expect(toggle.title).toBe("Finish the transcript first.");
});

it("summarizes a collected material and an archived page in Archive", async () => {
  await db.courseArchives.add({
    id: "100",
    courseId: "100",
    title: "倫理",
    sourceUrl: "",
    keepVideo: false,
    chapters: [{ id: "1", title: "1. 個人主義", order: 1 }],
    items: [
      {
        id: "i1",
        courseId: "100",
        chapterId: "1",
        materialId: "1",
        chapterTitle: "1. 個人主義",
        title: "講義音声",
        order: 1,
        kind: "audio",
        sourceUrl: "",
        selected: true,
        status: "done",
        text: "自己本位とは他人の自由も認めること。",
        files: [],
      },
      {
        id: "i2",
        courseId: "100",
        chapterId: "1",
        materialId: "2",
        chapterTitle: "1. 個人主義",
        title: "未取得",
        order: 2,
        kind: "document",
        sourceUrl: "",
        selected: false,
        status: "missing",
        text: "",
        files: [],
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  } as never);
  await db.notes.add({ ...notes[1], archivedAt: 1 });
  await render(<ArchiveBrowse />);
  await vi.waitFor(() =>
    expect(host.querySelector(".archive-browse-material")).toBeTruthy(),
  );
  const [done, missing] = host.querySelectorAll(".archive-browse-material");
  expect(button("Summarize", missing)).toBeUndefined();
  await click(button("Summarize", done));
  expect(done.querySelector(".page-summary h2")?.textContent).toBe(
    "Summarize this material",
  );
  expect(request()).toContain(
    "[S1] 講義音声\n自己本位とは他人の自由も認めること。",
  );
  vi.mocked(generate).mockResolvedValueOnce("自由の相互承認 [S1]");
  await click(button("Summarize", done.querySelector(".page-summary")!));
  await vi.waitFor(() =>
    expect(done.querySelector(".answer-text")?.textContent).toBe(
      "自由の相互承認 [S1]",
    ),
  );
  await click(button("Save as a page", done));
  await vi.waitFor(() => expect(toasts).toContain("Saved to Library."));
  expect(
    (await db.notes.toArray()).find((n) => n.title === "Summary: 講義音声"),
  ).toMatchObject({ course: "倫理" });

  // Opening another summary closes the first.
  const row = host.querySelector(".archive-work-panel .collection-row")!;
  await click(button("Summarize", row));
  expect(host.querySelectorAll(".page-summary")).toHaveLength(1);
  expect(row.querySelector(".page-summary h2")?.textContent).toBe(
    "Summarize this page",
  );
  expect(request()).toContain("[S1] 資料\n金力には責任を伴う。");
});
