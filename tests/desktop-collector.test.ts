// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testLocks } from "./helpers/locks";

// The packaged collector (desktop-entry.ts) with made-up Study pages; `invoke`
// answers its requests as src-tauri/src/collection/runner.rs does.
const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));

const TEXT =
  "参考：https://example.com/guide、提出期限は12月25日です。第3章を読むこと。 https://cdn.nnn.ed.nico/配布（1）.pdf?Signature=x";
const movie = "https://api.nnn.ed.nico/v2/material/courses/1/chapters/1/movies";
let speech: "done" | "running";

function study(url: string) {
  if (url.startsWith(movie))
    return {
      progress_status: "passed",
      permissions: { section_use: { active: true } },
      videos: [{ files: { mp4: { url: "https://cdn.nnn.ed.nico/v.mp4" } } }],
    };
  const section = { passed: true, content_url: "https://www.nnn.ed.nico/t" };
  if (url.includes("/chapters/1"))
    return {
      chapter: {
        id: 1,
        title: "第1章",
        sections: [
          { id: 1, title: "講義", resource_type: "movie", ...section },
          { id: 2, title: "資料", resource_type: "text", ...section },
        ],
      },
    };
  if (url.includes("/courses/1"))
    return { course: { title: "科目", chapters: [{ id: 1, title: "第1章" }] } };
  return `<main>${TEXT}</main>`;
}

function helper(method: string, job: string) {
  if (method === "hello") return { protocol: 1 };
  if (method === "files") return { files: [] };
  if (method === "read-text") return { text: "文字起こし", done: true };
  if (method !== "status") return {};
  return job === "prepare" || speech === "done"
    ? { state: "done", result: { file: "t.md", audio: "a.wav" } }
    : { state: "running", stage: "Transcribing…" };
}

function pump(task: unknown, status: Record<string, unknown>) {
  const collector = (window as any).__zenrichArchive;
  let body: string | undefined;
  const answer = (op: string, args: any) => {
    if (op === "helper-call") return helper(args.method, args.params.job);
    if (op === "get") {
      const page = study(args.url);
      body = typeof page === "string" ? page : JSON.stringify(page);
      const type = typeof page === "string" ? "text/html" : "application/json";
      const headers = { "content-type": `${type}; charset=utf-8` };
      return { id: 1, status: 200, url: args.url, headers };
    }
    if (op !== "read") return null;
    if (body === undefined) return { done: true };
    const data = Buffer.from(body).toString("base64");
    body = undefined;
    return { done: false, data };
  };
  collector.start(task);
  const timer = setInterval(() => {
    for (let m = collector.take(); m; m = collector.take()) {
      if (m.op === "progress") status.progress = m.message;
      else if (m.op === "finish") {
        clearInterval(timer);
        Object.assign(status, { running: false, error: m.error });
      } else if (m.id) collector.resolve(m.id, { value: answer(m.op, m.args) });
    }
  }, 1);
}

async function follow() {
  await import("../src/archive/desktop-entry");
  const { desktopTask, desktopTaskBusy } =
    await import("../src/archive/desktop-client");
  const { createFollower } = await import("../src/study/follow");
  const follower = createFollower({ task: desktopTask, busy: desktopTaskBusy });
  follower.request("1");
  return follower;
}

beforeEach(async () => {
  vi.resetModules();
  // Each packaged run is a new window.
  vi.stubGlobal("window", Object.create(window));
  (window as any).__TAURI_INTERNALS__ = {};
  history.replaceState(null, "", "/archive-runtime.html");
  vi.stubGlobal("navigator", { locks: testLocks() });
  let status: Record<string, unknown> = {};
  native.invoke.mockImplementation(async (command: string, args: any) => {
    if (command === "desktop_collection_start")
      pump(args.task, (status = { running: true, progress: "" }));
    if (command === "desktop_collection_stop")
      (window as any).__zenrichArchive.stop();
    return { ...status };
  });
});
afterEach(async () => {
  const { db } = await import("../src/core/db");
  await db.delete();
  vi.unstubAllGlobals();
});

it("keeps Japanese text that follows a link without a space", async () => {
  speech = "done";
  const follower = await follow();
  await vi.waitFor(
    () => expect(follower.state().finishedAt).toBeTypeOf("number"),
    { timeout: 5000 },
  );
  const { db } = await import("../src/core/db");
  const [note] = await db.notes.where("kind").equals("document").toArray();
  expect(note.body).toBe(
    "参考：https://example.com、提出期限は12月25日です。第3章を読むこと。 https://cdn.nnn.ed.nico",
  );
});

it.each([
  "配布.pdf?Signature=SECRET&Policy=SECRET",
  "配布.pdf#token=SECRET",
  "配布.pdf?SECRET",
  "配布.pdf;jsessionid=SECRET",
  "配布/hdnts=exp~hmac=SECRET/v.m3u8",
  "x?name=配布.pdf&X%2DSig=SECRET",
])("never keeps a signature after an unencoded name: %s", async (path) => {
  await import("../src/archive/desktop-entry");
  const { privateText } = await import("../src/archive/desktop-runtime");
  expect(privateText(`資料 https://cdn.nnn.ed.nico/${path} 次の文`)).toBe(
    "資料 https://cdn.nnn.ed.nico 次の文",
  );
});

it("does not report a stopped transcript pass as saved", async () => {
  speech = "running";
  const follower = await follow();
  await vi.waitFor(
    () => expect(follower.state().progress).toBe("Transcribing…"),
    { timeout: 5000 },
  );
  await follower.stop("1");
  const { db } = await import("../src/core/db");
  expect((await db.archiveJobs.toArray())[0].status).toBe("paused");
  expect(await db.notes.count()).toBe(0);
  expect(follower.state()).toMatchObject({ running: false, error: "" });
  expect(follower.state().finishedAt).toBeUndefined();
});
