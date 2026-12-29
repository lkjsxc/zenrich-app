// @vitest-environment jsdom
// The Assistant chat on the embedded study agent: streaming text and
// thinking, live lookups, steering, follow-ups, Stop, provider changes and
// line citations that open the cited lines (also after the page changed).
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { defaultSettings, type Note } from "../src/core/schema";
import { AppContext, type AppContextType } from "../src/ui/context";
import { db, newNote } from "../src/core/db";
import { Assistant, resetChat } from "../src/modules/Assistant";
import { locate, type Target } from "../src/ai/assistant-session";
import { SourceViewer } from "../src/ui/assistant/SourceViewer";
import { StudyTools } from "../src/ai/agent";
import { blocks, Rich } from "../src/ui/assistant/Rich";
import { parseCitations, type Material } from "../src/ai/citations";
import {
  describe as describeStep,
  merge,
  partlyRead,
} from "../src/ui/assistant/activity";
import type { ChatFocus } from "../src/ai/chat";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const focus = vi.hoisted(() => ({ value: undefined as ChatFocus | undefined }));
vi.mock("../src/ai/useChatFocus", () => ({ useChatFocus: () => focus.value }));

const provider = {
  protocol: "openai" as const,
  baseUrl: "https://example.org/v1",
  model: "study-model",
  maxTokens: 1200,
  contextChars: 16000,
  instruction: "",
};
const settings = { ...defaultSettings, provider };
const lecture = newNote({
  id: "lec",
  title: "第5回 講義",
  course: "倫理",
  body: "序章\n\n同意は一度きりではない。\nいつでも撤回できると伝える。\n記録の前に目的を説明する。",
  updatedAt: 100,
});
const other = newNote({
  id: "other",
  title: "資料",
  course: "倫理",
  body: "金力には責任を伴う。",
  updatedAt: 100,
});
let root: Root, host: HTMLElement, opened: (string | null)[];
let pages: Note[];

function render(notes: Note[] = pages, s = settings) {
  pages = notes;
  const value: AppContextType = {
    notes,
    tasks: [],
    cards: [],
    decks: [],
    settings: s,
    route: "assistant",
    query: "",
    setQuery() {},
    noteId: null,
    openNote() {},
    openInLibrary: (id) => opened.push(id),
    go() {},
    notify() {},
    run: async (fn) => {
      try {
        await fn();
        return true;
      } catch {
        return false;
      }
    },
  };
  return act(async () =>
    root.render(
      <AppContext.Provider value={value}>
        <Assistant />
      </AppContext.Provider>,
    ),
  );
}

// Provider responses: OpenAI-compatible SSE, optionally held open.
const http = vi.fn<typeof fetch>();
const encoder = new TextEncoder();
const frame = (delta: unknown, finish: string | null = null) =>
  "data: " +
  JSON.stringify({ choices: [{ delta, finish_reason: finish }] }) +
  "\n\n";
function sse(...frames: string[]) {
  return new Response(
    new ReadableStream({
      start(c) {
        for (const f of frames) c.enqueue(encoder.encode(f));
        c.enqueue(encoder.encode("data: [DONE]\n\n"));
        c.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}
/** A response the test writes to, frame by frame, then ends. */
function held() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(
    new ReadableStream({ start: (c) => void (controller = c) }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
  return {
    response,
    push: (f: string) => controller.enqueue(encoder.encode(f)),
    end: () => {
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  };
}
const call = (name: string, args: unknown, id = name) =>
  frame(
    {
      tool_calls: [
        {
          id,
          index: 0,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    "tool_calls",
  );
const text = (t: string) => frame({ content: t });
const stop = frame({}, "stop");
const sent = (i: number) =>
  JSON.parse(http.mock.calls[i][1]!.body as string) as {
    messages: { role: string; content: string }[];
  };

const q = (s: string) => host.querySelector(s);
const all = (s: string) => [...host.querySelectorAll(s)];
const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (b) =>
      b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  ) as HTMLButtonElement | undefined;
const click = async (el: Element | undefined | null) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
};
async function typeIn(value: string) {
  await act(async () => {
    const box = q("textarea") as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function press(key: string, init: KeyboardEventInit = {}) {
  let untouched = true;
  await act(async () => {
    untouched = q("textarea")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  });
  return untouched;
}
/** What the composer's hint promises: Ctrl+Enter sends. */
const sendKey = () => press("Enter", { ctrlKey: true });
/** Drops a file on the conversation. */
async function addFile(...files: File[]) {
  await act(async () => {
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer: { types: ["Files"], files } });
    q(".chat")!.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
  });
}
const settle = () => act(() => new Promise((r) => setTimeout(r, 60)));

beforeEach(async () => {
  vi.stubGlobal("fetch", http);
  await db.delete();
  await db.open();
  resetChat();
  focus.value = undefined;
  opened = [];
  pages = [lecture, other];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  http.mockReset();
  vi.unstubAllGlobals();
});

describe("Assistant chat on the study agent", () => {
  it("streams thinking, lookups and the answer, then opens a checked line citation", async () => {
    focus.value = { label: "倫理 · 第5回", noteIds: ["lec"] };
    const answer = held();
    http
      .mockResolvedValueOnce(
        sse(
          frame({ reasoning_content: "Search first." }),
          text("Let me check. "),
          call("search_materials", { query: "撤回" }),
        ),
      )
      .mockResolvedValueOnce(
        sse(call("read_material", { noteId: "lec", startLine: 3, endLine: 4 })),
      )
      .mockResolvedValueOnce(answer.response);
    await render();
    expect(q(".chat-context")?.textContent).toContain(
      "Can open 倫理 · 第5回 and your other lectures",
    );
    await typeIn("撤回について");
    await sendKey();
    await vi.waitFor(() =>
      expect(all(".act-line").map((l) => l.textContent)).toEqual([
        expect.stringContaining("Found 1 match for “撤回”"),
        expect.stringContaining("Read 第5回 講義 · L3–L4"),
      ]),
    );
    // Text written before a lookup stays as a quiet note, not the answer.
    expect(q(".note-line")?.textContent).toBe("Let me check.");
    // Folded: one line with the thought under way.
    expect(q(".chat-thinking")?.hasAttribute("open")).toBe(false);
    expect(q(".thinking-title")?.textContent).toBe("Thinking");
    expect(q(".thinking-now")?.textContent).toBe("Search first.");
    expect(q(".thinking-text")?.textContent).toBe("Search first.");
    // Steer, Follow up and Stop replace Send while it works.
    expect(button("Stop")).toBeTruthy();
    expect(button("Send")).toBeUndefined();

    answer.push(text("撤回はいつでも可能です [S1 L3"));
    await vi.waitFor(() =>
      expect(q(".chat-bubble.rich")?.textContent).toContain("撤回はいつでも"),
    );
    expect(q(".chat-status")?.textContent).toContain("Writing…");
    answer.push(text("-L4]。なお [S2 L1] も参照。"));
    answer.push(stop);
    answer.end();
    await vi.waitFor(() => expect(q(".cite-list")).toBeTruthy());

    // The read tool lines are checked; S2 was never read this turn.
    const chips = all(".chat-bubble.rich .cite");
    expect(chips.map((c) => [c.className, c.textContent])).toEqual([
      ["cite verified", "S1L3–L4"],
      ["cite unverified", "S2L1"],
    ]);
    expect(q(".cite-list p")?.textContent).toBe(
      "1 of 2 citations checked against the lines read",
    );
    expect(q(".cite-row.verified")?.textContent).toContain("第5回 講義L3–L4");
    expect(q(".cite-row.unverified")?.textContent).toContain("not checked");
    expect(q(".chat-thinking summary")?.textContent).toMatch(
      /^(Thoughts|Thought for \d+ s)$/,
    );
    // Done: the lookups fold into one line.
    expect(q(".activity-toggle")?.textContent).toBe(
      "2 lookups · read 第5回 講義",
    );

    await click(chips[0]);
    const viewer = q(".source-viewer")!;
    expect(viewer.querySelector(".source-hint")?.textContent).toContain(
      "Checked: the assistant read these lines",
    );
    expect(
      [...viewer.querySelectorAll(".source-line.hit")].map(
        (l) => l.textContent,
      ),
    ).toEqual(["3同意は一度きりではない。", "4いつでも撤回できると伝える。"]);
    await click(button("Open in Library"));
    expect(opened).toEqual(["lec"]);

    // The unchecked reference still opens, with a warning.
    await click(chips[1]);
    expect(q(".source-hint")?.textContent).toContain("Not checked");
    expect(q(".source-head strong")?.textContent).toBe("資料");
  });

  it("follows an edited page to the cited text, and explains a deleted one", async () => {
    http
      .mockResolvedValueOnce(sse(call("read_material", { noteId: "lec" })))
      .mockResolvedValueOnce(sse(text("説明する [S1 L5]"), stop));
    await render();
    await typeIn("目的は？");
    await sendKey();
    await vi.waitFor(() => expect(q(".cite.verified")).toBeTruthy());

    // Two lines inserted above: the same text is now line 7.
    await render([
      { ...lecture, body: "新\n新\n" + lecture.body, updatedAt: 200 },
      other,
    ]);
    await click(q(".cite.verified"));
    expect(q(".source-hint")?.textContent).toBe(
      "This page was edited after the answer. The cited text is now at L7.",
    );
    expect(q(".source-line.hit")?.textContent).toBe(
      "7記録の前に目的を説明する。",
    );

    // The cited text is gone: show what was cited, without a highlight.
    await act(async () => root.render(<></>));
    await render([{ ...lecture, body: "全く別の内容", updatedAt: 300 }, other]);
    await click(q(".cite.verified"));
    expect(q(".source-hint")?.textContent).toContain(
      "the cited text is no longer in it",
    );
    expect(q(".source-cited pre")?.textContent).toBe(
      "記録の前に目的を説明する。",
    );
    expect(q(".source-line.hit")).toBeNull();

    await render([other]);
    await click(q(".cite.verified"));
    expect(q(".source-hint")?.textContent).toBe(
      "This page was deleted or archived after the answer.",
    );
    expect(button("Open in Library")).toBeUndefined();
  });

  it("sends with Ctrl+Enter or Cmd+Enter; Enter alone is a new line", async () => {
    http
      .mockResolvedValueOnce(sse(text("一つ目。"), stop))
      .mockResolvedValueOnce(sse(text("二つ目。"), stop));
    await render();
    expect(q("#chat-keys")?.textContent).toBe(
      "Ctrl+Enter sends · Enter starts a new line",
    );
    expect(q("textarea")?.getAttribute("aria-describedby")).toBe("chat-keys");
    await typeIn("一行目");
    // The browser adds the line itself, so the key must be left alone.
    for (const init of [{}, { shiftKey: true }, { altKey: true }])
      expect(await press("Enter", init)).toBe(true);
    // Confirming Japanese input is not sending.
    expect(await press("Enter", { ctrlKey: true, isComposing: true })).toBe(
      true,
    );
    expect(http).not.toHaveBeenCalled();
    expect((q("textarea") as HTMLTextAreaElement).value).toBe("一行目");

    expect(await press("Enter", { ctrlKey: true })).toBe(false);
    await vi.waitFor(() =>
      expect(all(".chat-message.assistant.done")).toHaveLength(1),
    );
    await typeIn("次");
    expect(await press("Enter", { metaKey: true })).toBe(false);
    await vi.waitFor(() =>
      expect(all(".chat-message.assistant.done")).toHaveLength(2),
    );
  });

  it("steers the running answer, queues a follow-up and answers both", async () => {
    const first = held();
    http
      .mockResolvedValueOnce(first.response)
      .mockResolvedValueOnce(
        sse(text("撤回に絞ると: いつでも撤回できます。"), stop),
      )
      .mockResolvedValueOnce(sse(text("記録は野帳に。"), stop));
    await render();
    await typeIn("同意について");
    await sendKey();
    await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(1));

    expect(q("#chat-keys")?.textContent).toBe(
      "Ctrl+Enter steers this answer · Alt+Enter queues a follow-up · Esc stops",
    );
    await typeIn("撤回だけに絞って");
    expect(await press("Enter")).toBe(true);
    expect(q(".chat-queue")).toBeNull();
    await sendKey();
    expect(q(".chat-queue")?.textContent).toContain(
      "Steering at the next step: 撤回だけに絞って",
    );
    await typeIn("記録はどうする？");
    await press("Enter", { altKey: true });
    expect(all(".chat-message.user.waiting .chat-label")[0]?.textContent).toBe(
      "Queued follow-up",
    );
    expect((q("textarea") as HTMLTextAreaElement).value).toBe("");

    // The first request calls a tool; steering enters before the next one.
    first.push(
      call("read_material", { noteId: "lec", startLine: 1, endLine: 2 }),
    );
    first.end();
    await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(3));
    const second = sent(1).messages;
    expect(second.at(-1)).toEqual({
      role: "user",
      content: "撤回だけに絞って",
    });
    await vi.waitFor(() =>
      expect(all(".chat-message.assistant.done")).toHaveLength(2),
    );
    await click(q(".activity-toggle"));
    expect(q(".steer-line")?.textContent).toBe("You steered: 撤回だけに絞って");
    expect(q(".chat-queue")).toBeNull();
    // The follow-up carries the steered conversation.
    const third = sent(2).messages.map((m) => m.content);
    expect(third).toContain("撤回だけに絞って");
    expect(third).toContain("撤回に絞ると: いつでも撤回できます。");
    expect(
      all(".chat-message.user .chat-label").map((l) => l.textContent),
    ).toEqual(["Follow-up"]);
    expect(button("Send")).toBeTruthy();
    await click(button("Assistant options"));
    expect(button("Compact the conversation")).toBeTruthy();
  });

  it("stops at once with Esc, keeps nothing and drops queued follow-ups", async () => {
    const first = held();
    http.mockResolvedValueOnce(first.response);
    await render();
    await typeIn("長い質問");
    await sendKey();
    first.push(text("途中まで"));
    await vi.waitFor(() =>
      expect(q(".chat-bubble.rich")?.textContent).toContain("途中まで"),
    );
    await typeIn("次の質問");
    await press("Enter", { altKey: true });
    await press("Escape");
    await vi.waitFor(() =>
      expect(q(".chat-message.assistant.stopped")).toBeTruthy(),
    );
    expect(q(".chat-error.stopped")?.textContent).toBe(
      "Stopped. The partial answer above is not kept in the conversation.",
    );
    expect(q(".chat-message.user.waiting .chat-label")?.textContent).toBe(
      "Not asked: the conversation stopped first",
    );
    expect((http.mock.calls[0][1]!.signal as AbortSignal).aborted).toBe(true);

    // The next question goes without the stopped turn.
    http.mockResolvedValueOnce(sse(text("はい。"), stop));
    await typeIn("もう一度");
    await sendKey();
    await vi.waitFor(() =>
      expect(q(".chat-message.assistant.done")).toBeTruthy(),
    );
    const messages = sent(1).messages.map((m) => m.content);
    expect(messages.join("\n")).not.toContain("長い質問");
  });

  it("reads an added file here, sends its text with the message and keeps it out of Library", async () => {
    http
      .mockResolvedValueOnce(sse(text("締切は金曜です [S1 L2]"), stop))
      .mockResolvedValueOnce(sse(text("はい。"), stop))
      .mockResolvedValueOnce(sse(text("別の会話。"), stop));
    await render([other]);
    await addFile(new File(["提出について\n締切は金曜日。"], "課題.txt"));
    // Nothing is sent while the text is still being read.
    await vi.waitFor(() => expect(q(".file-chip.ready")).toBeTruthy());
    expect(q(".file-chip")?.textContent).toContain("課題.txt");
    expect(http).not.toHaveBeenCalled();
    expect(button("Send")?.disabled).toBe(true);
    await typeIn("締切はいつ？");
    await sendKey();
    await vi.waitFor(() => expect(q(".cite.verified")).toBeTruthy());

    const first = JSON.stringify(sent(0));
    expect(first).toContain("締切は金曜日。");
    expect(first).toContain("added a file to this message");
    // It moved from the box to the message, and opens beside the chat.
    expect(q(".file-chip")).toBeNull();
    expect(q(".chat-message.user .sent-files")?.textContent).toContain(
      "課題.txt",
    );
    await click(q(".sent-files button"));
    expect(q(".source-body")?.textContent).toContain("締切は金曜日。");
    expect(button("Open in Library")).toBeUndefined();
    await click(q(".cite.verified"));
    expect(q(".source-hint")?.textContent).toContain("Checked");
    expect(await db.notes.count()).toBe(0);

    // The next message still has it, without being told it was just added.
    await typeIn("ありがとう");
    await sendKey();
    await vi.waitFor(() =>
      expect(all(".chat-message.assistant.done")).toHaveLength(2),
    );
    const second = JSON.stringify(sent(1));
    expect(second).toContain("締切は金曜日。");
    expect(second).not.toContain("added a file to this message");

    await click(button("New session"));
    await typeIn("こんにちは");
    await sendKey();
    await vi.waitFor(() =>
      expect(all(".chat-message.assistant.done")).toHaveLength(1),
    );
    expect(JSON.stringify(sent(2))).not.toContain("締切は金曜日。");
  });

  it("does not hand a file sent to one AI to the next one", async () => {
    http.mockImplementation(async () => sse(text("はい。"), stop));
    await render([other]);
    await addFile(new File(["秘密のメモ"], "memo.txt"));
    await vi.waitFor(() => expect(q(".file-chip.ready")).toBeTruthy());
    await typeIn("読んで");
    await sendKey();
    await vi.waitFor(() =>
      expect(all(".chat-message.assistant.done")).toHaveLength(1),
    );
    await render([other], {
      ...settings,
      provider: { ...provider, model: "another-model" },
    });
    await typeIn("続けて");
    await sendKey();
    await vi.waitFor(() =>
      expect(all(".chat-message.assistant.done")).toHaveLength(2),
    );
    expect(JSON.stringify(sent(0))).toContain("秘密のメモ");
    expect(JSON.stringify(sent(1))).not.toContain("秘密のメモ");
    expect(q(".chat-divider")?.textContent).toContain(
      "Nor are the files another AI answered about.",
    );
  });

  it("says which files an AI has after changing to another one and back", async () => {
    http.mockImplementation(async () => sse(text("はい。"), stop));
    const another = {
      ...settings,
      provider: { ...provider, model: "another-model" },
    };
    const done = (n: number) =>
      vi.waitFor(() =>
        expect(all(".chat-message.assistant.done")).toHaveLength(n),
      );
    await render([other]);
    await addFile(new File(["秘密のメモ"], "memo.txt"));
    await vi.waitFor(() => expect(q(".file-chip.ready")).toBeTruthy());
    await typeIn("読んで");
    await sendKey();
    await done(1);
    await click(q(".chat-destination"));
    expect(q(".agent-preview")?.textContent).toContain("the file you added");
    await render([other], another);
    expect(q(".agent-preview")?.textContent).not.toContain("you added");
    await typeIn("続けて");
    await sendKey();
    await done(2);
    await render([other]);
    await typeIn("戻ったよ");
    await sendKey();
    await done(3);
    expect(JSON.stringify(sent(2))).toContain("秘密のメモ");
    expect(all(".chat-divider").at(-1)?.textContent).toBe(
      "Now using study-model. Earlier messages stay here but are not sent to it. It can still read the files you sent to it before.",
    );
  });

  it("puts a message and its file back when it failed or was stopped", async () => {
    const box = () => (q("textarea") as HTMLTextAreaElement).value;
    // Longer than the thousand characters an earlier file gets.
    const lines = Array.from({ length: 120 }, (_, i) => `${i + 1}番目の決まり`);
    http.mockResolvedValueOnce(new Response("no", { status: 401 }));
    await render([other]);
    await addFile(new File([lines.join("\n")], "決まり.txt"));
    await vi.waitFor(() => expect(q(".file-chip.ready")).toBeTruthy());
    await typeIn("まとめて");
    await sendKey();
    await vi.waitFor(() => expect(q(".chat-error[role=alert]")).toBeTruthy());
    expect(box()).toBe("まとめて");
    expect(q(".file-chip.ready")?.textContent).toContain("決まり.txt");

    // Stopped: something typed meanwhile is not replaced.
    const running = held();
    http.mockResolvedValueOnce(running.response);
    await sendKey();
    await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(2));
    expect(q(".file-chip")).toBeNull();
    await typeIn("書きかけ");
    await press("Escape");
    await vi.waitFor(() => expect(q(".chat-error.stopped")).toBeTruthy());
    expect(box()).toBe("書きかけ");
    expect(q(".file-chip.ready")).toBeTruthy();

    http.mockResolvedValueOnce(sse(text("まとめました。"), stop));
    await sendKey();
    await vi.waitFor(() =>
      expect(q(".chat-message.assistant.done")).toBeTruthy(),
    );
    const last = JSON.stringify(sent(2));
    expect(last).toContain("added a file to this message");
    expect(last).toContain("120番目の決まり");
    expect(q(".file-chip")).toBeNull();
    expect(q(".chat-partly")).toBeNull();
  });

  it("returns corrections and follow-ups that were not answered, and no file twice", async () => {
    const box = () => (q("textarea") as HTMLTextAreaElement).value;
    const memo = () => new File(["メモ"], "memo.txt");
    const running = held();
    http.mockResolvedValueOnce(running.response);
    await render([other]);
    await addFile(memo());
    await vi.waitFor(() => expect(q(".file-chip.ready")).toBeTruthy());
    await typeIn("質問");
    await sendKey();
    await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(1));
    await typeIn("短く");
    await sendKey();
    await typeIn("次の質問");
    await press("Enter", { altKey: true });
    await addFile(memo());
    await vi.waitFor(() => expect(q(".file-chip.ready")).toBeTruthy());
    await typeIn("書きかけ");
    await click(button("Stop"));
    await vi.waitFor(() => expect(q(".chat-error.stopped")).toBeTruthy());
    // The thread still shows the questions, but not the correction.
    expect(box()).toBe("短く\n\n書きかけ");
    expect(all(".file-chip")).toHaveLength(1);

    // An answered question stays; only the failed follow-up returns.
    const next = held();
    http
      .mockResolvedValueOnce(next.response)
      .mockResolvedValueOnce(new Response("no", { status: 401 }));
    await typeIn("一つ目");
    await sendKey();
    await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(2));
    await typeIn("二つ目");
    await press("Enter", { altKey: true });
    next.push(text("答え"));
    next.push(stop);
    next.end();
    await vi.waitFor(() => expect(q(".chat-error[role=alert]")).toBeTruthy());
    expect(box()).toBe("二つ目");
    expect(q(".file-chip")).toBeNull();
  });

  it("returns a correction the answer had taken when it is stopped", async () => {
    const box = () => (q("textarea") as HTMLTextAreaElement).value;
    const first = held();
    const second = held();
    http
      .mockResolvedValueOnce(first.response)
      .mockResolvedValueOnce(second.response);
    await render();
    await typeIn("要約して");
    await sendKey();
    await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(1));
    await typeIn("英語で");
    await sendKey();
    first.push(call("list_materials", {}));
    first.end();
    await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(2));
    expect(sent(1).messages.at(-1)?.content).toBe("英語で");
    await click(button("Stop"));
    await vi.waitFor(() => expect(q(".chat-error.stopped")).toBeTruthy());
    expect(box()).toBe("要約して\n\n英語で");
  });

  it("says when only a part of an added file was read", async () => {
    http.mockResolvedValueOnce(sse(text("要約です。"), stop));
    await render([other]);
    const lines = Array.from({ length: 900 }, (_, i) => `${i + 1}番目の決まり`);
    await addFile(new File([lines.join("\n")], "決まり.txt"));
    await vi.waitFor(() => expect(q(".file-chip.ready")).toBeTruthy());
    await typeIn("まとめて");
    await sendKey();
    await vi.waitFor(() => expect(q(".chat-partly")).toBeTruthy());
    expect(q(".chat-partly")?.textContent).toMatch(
      /^The assistant read \d+ of 900 lines of 決まり\.txt\.$/,
    );
  });

  it("offers starters only while the box is empty", async () => {
    await render([other]);
    expect(all(".prompt-chips button")).toHaveLength(3);
    await typeIn("書きかけ");
    expect(q(".prompt-chips")).toBeNull();
    await typeIn("");
    expect(q(".prompt-chips")).toBeTruthy();
    await addFile(new File(["メモ"], "memo.txt"));
    expect(q(".prompt-chips")).toBeNull();
  });

  it("says why a file cannot go, and lets it be removed", async () => {
    await render();
    await typeIn("これは？");
    await addFile(new File(["x"], "program.exe"));
    await vi.waitFor(() => expect(q(".file-chip.failed")).toBeTruthy());
    expect(q(".file-chip.failed small")?.textContent).toContain(
      "This kind of file cannot be read.",
    );
    expect(q(".chat-hint")?.textContent).toContain(
      "Remove the file that could not be read",
    );
    await sendKey();
    expect(http).not.toHaveBeenCalled();
    await click(button("Remove program.exe"));
    expect(q(".file-chip")).toBeNull();
    expect(button("Send")?.disabled).toBe(false);
  });

  it("keeps files for the next message while an answer is running", async () => {
    const first = held();
    http.mockResolvedValueOnce(first.response);
    await render();
    await typeIn("質問");
    await sendKey();
    await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(1));
    await addFile(new File(["メモ"], "memo.txt"));
    await vi.waitFor(() => expect(q(".file-chip.ready")).toBeTruthy());
    await typeIn("これも見て");
    expect(q(".chat-hint")?.textContent).toContain("after this answer");
    expect(button("Steer")?.disabled).toBe(true);
    await sendKey();
    expect(q(".chat-queue")).toBeNull();
    expect((q("textarea") as HTMLTextAreaElement).value).toBe("これも見て");
    first.push(text("答え"));
    first.push(stop);
    first.end();
    await vi.waitFor(() => expect(button("Send")?.disabled).toBe(false));
    expect(q(".file-chip.ready")).toBeTruthy();
  });

  it("shows provider failures on the turn in plain words", async () => {
    http.mockResolvedValueOnce(new Response("busy", { status: 429 }));
    await render();
    await typeIn("質問");
    await sendKey();
    await vi.waitFor(() => expect(q(".chat-error[role=alert]")).toBeTruthy());
    expect(q(".chat-error")?.textContent).toContain("rate-limiting");
    expect(button("Send")).toBeTruthy();
  });

  it("starts a new session when the provider changes, and on New session", async () => {
    http
      .mockResolvedValueOnce(sse(text("一つ目。"), stop))
      .mockResolvedValueOnce(sse(text("二つ目。"), stop));
    await render();
    await typeIn("最初");
    await sendKey();
    await vi.waitFor(() =>
      expect(q(".chat-message.assistant.done")).toBeTruthy(),
    );
    await render(pages, {
      ...settings,
      provider: { ...provider, model: "other-model" },
    });
    await typeIn("次");
    await sendKey();
    await vi.waitFor(() =>
      expect(all(".chat-message.assistant.done")).toHaveLength(2),
    );
    expect(q(".chat-divider")?.textContent).toBe(
      "Now using other-model. Earlier messages stay here but are not sent to it.",
    );
    expect(
      sent(1)
        .messages.map((m) => m.content)
        .join("\n"),
    ).not.toContain("一つ目。");
    await click(button("New session"));
    expect(q(".chat-message")).toBeNull();
  });

  it("tells what the assistant may read before sending", async () => {
    focus.value = { label: "倫理 · 第9回", noteIds: [] };
    await render();
    expect(q(".chat-context p")?.textContent).toContain(
      "倫理 · 第9回 is not in Library yet. Your 2 Library pages can be opened when you ask about them.",
    );
    await click(q(".chat-destination"));
    const preview = q(".agent-preview")!.textContent!;
    expect(preview).toContain("your 2 Library pages (archived pages excluded)");
    expect(preview).toContain("search_materials");
    expect(preview).toContain("Reply to what the student just said");
    expect(q(".footnote")?.textContent).toContain(
      "what the assistant looks up in your 2 Library pages",
    );
  });
});

describe("assistant presentation helpers", () => {
  const target: Target = {
    noteId: "lec",
    title: "第5回 講義",
    course: "倫理",
    startLine: 3,
    endLine: 4,
    excerpt: "同意は一度きりではない。\nいつでも撤回できると伝える。",
    verified: true,
    label: "S1",
    readAt: 100,
  };
  it("locates a citation in the current, moved, stale and missing page", () => {
    expect(locate(target, [lecture])).toMatchObject({
      state: "current",
      startLine: 3,
      endLine: 4,
    });
    expect(locate({ ...target, verified: false }, [lecture]).state).toBe(
      "unverified",
    );
    const crlf = { ...lecture, body: "x\r\n" + lecture.body, updatedAt: 2 };
    expect(locate(target, [crlf])).toMatchObject({
      state: "moved",
      startLine: 4,
      endLine: 5,
    });
    expect(
      locate(target, [{ ...lecture, body: "短い", updatedAt: 3 }]),
    ).toMatchObject({ state: "stale", startLine: 0 });
    expect(locate(target, []).state).toBe("missing");
  });
  it("tells a file read in part from one read whole and searched", async () => {
    const run = async (
      body: string,
      calls: [string, object][],
      compact = false,
    ) => {
      const file = { ...lecture, id: "f", title: "a.txt", body };
      const tools = new StudyTools({ notes: [file] }, new Map(), compact);
      const steps = [];
      for (const [name, args] of calls)
        steps.push({
          kind: "tool" as const,
          automatic: false,
          call: { id: "1", name, args },
          result: await tools.execute(
            name,
            args,
            new AbortController().signal,
            6000,
          ),
        });
      return partlyRead(
        [{ id: "f", name: "a.txt", size: 1 }],
        steps,
        new Map([["f", file]]),
      );
    };
    const read: [string, object] = ["read_material", { noteId: "f" }];
    const lines = Array.from({ length: 30 }, (_, i) => `決まり ${i + 1}`);
    expect(
      await run(lines.join("\n"), [
        read,
        ["search_materials", { query: "決まり" }],
      ]),
    ).toEqual([]);
    expect(
      await run("あ".repeat(9000) + "\n終わり", [
        read,
        ["read_material", { noteId: "f", startLine: 2 }],
      ]),
    ).toEqual(["The assistant read only a part of a.txt."]);
  });
  it("describes lookups without raw JSON and merges adjacent ranges", () => {
    const notes = new Map([[lecture.id, lecture]]);
    expect(
      describeStep(
        {
          kind: "tool",
          automatic: false,
          call: {
            id: "1",
            name: "read_material",
            args: { noteId: "lec", startLine: 10 },
          },
        },
        notes,
      ).text,
    ).toBe("Reading 第5回 講義 · L10–L89");
    expect(
      describeStep(
        {
          kind: "tool",
          automatic: false,
          call: { id: "1", name: "search_materials", args: { query: "x" } },
          result: {
            text: "duplicate_call",
            error: "duplicate_call",
            ranges: [],
            truncated: false,
          },
        },
        notes,
      ),
    ).toEqual({ text: "Skipped a repeated lookup", ranges: [], failed: true });
    expect(
      merge([
        { noteId: "a", startLine: 5, endLine: 6 },
        { noteId: "a", startLine: 1, endLine: 4 },
        { noteId: "b", startLine: 1, endLine: 1 },
      ]),
    ).toEqual([
      { noteId: "a", startLine: 1, endLine: 6 },
      { noteId: "b", startLine: 1, endLine: 1 },
    ]);
  });
  it("renders each range of a compound marker as its own line chip", async () => {
    const lecture = {
      id: "lec",
      title: "第3回 講義",
      course: "倫理",
      sourceUrl: "",
      updatedAt: 1,
      body: "今日は同意です。\n二行目\n同意を記録します。\n",
    };
    const materials: Material[] = [
      { ref: "S1", note: lecture, lines: lecture.body.split("\n") },
    ];
    const text = "同意を記録します[S1 L1, L3-L4]。";
    const citations = parseCitations(text, materials, [
      { noteId: "lec", startLine: 1, endLine: 3 },
    ]);
    const host = document.createElement("div");
    const r = createRoot(host);
    await act(async () => r.render(<Rich text={text} citations={citations} />));
    expect(
      [...host.querySelectorAll(".cite")].map((c) => [
        c.className,
        c.textContent,
      ]),
    ).toEqual([
      ["cite verified", "S1L1"],
      ["cite verified", "S1L3"],
    ]);
    // L4 is the blank line after the trailing newline: the chip shows L3.
    expect(host.textContent).not.toContain("[");
    await act(async () => r.unmount());
  });
  it("marks and scrolls to a search hit inside a wrapped one-line transcript", async () => {
    // About 3,900 characters: under the trimming limit, but dozens of rows.
    const parts = Array.from(
      { length: 60 },
      (_, i) => `えーと、${i + 1}つ目の話です。ここは試験に出ます。`,
    );
    parts.splice(41, 0, "今日いちばん大事なのは係数の読み方です。");
    const body = parts.join("") + "\n";
    const transcript = {
      id: "t",
      title: "統計 文字起こし",
      course: "統計",
      sourceUrl: "",
      updatedAt: 1,
      body,
    };
    const found = await new StudyTools({ notes: [transcript] }).execute(
      "search_materials",
      { query: "今日いちばん大事なのは係数" },
      new AbortController().signal,
    );
    const [c] = parseCitations(
      "[S1 L1-L2]",
      new StudyTools({ notes: [transcript] }).materials,
      found.ranges,
    );
    expect(c).toMatchObject({ verified: true, startLine: 1, endLine: 1 });
    expect(c.excerpt).toContain("今日いちばん大事");
    expect(c.excerpt.length).toBeLessThanOrEqual(240);
    const scrolled = vi.fn();
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    const host = document.createElement("div");
    const r = createRoot(host);
    await act(async () =>
      r.render(
        <AppContext.Provider
          value={{ notes: [transcript], openInLibrary() {} } as any}
        >
          <SourceViewer
            target={{ ...c, label: "S1", readAt: 1 }}
            onClose={() => {}}
          />
        </AppContext.Provider>,
      ),
    );
    expect(host.querySelector(".source-line")?.className).toBe(
      "source-line hit long",
    );
    expect(host.querySelector("mark")?.textContent).toBe(c.excerpt);
    expect(scrolled.mock.contexts[0]).toBe(host.querySelector("mark"));
    await act(async () => r.unmount());
    Element.prototype.scrollIntoView = before;
  });
  it("reads light Markdown into blocks, keeping an unclosed fence as code", () => {
    expect(blocks("# 見出し\n- a\n- b\n\n1. c\n> q\n```\ncode")).toEqual([
      { kind: "h", text: "見出し" },
      { kind: "ul", items: ["a", "b"] },
      { kind: "ol", items: ["c"] },
      { kind: "quote", lines: ["q"] },
      { kind: "code", text: "code" },
    ]);
  });
});
