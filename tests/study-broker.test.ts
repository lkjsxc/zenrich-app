import "fake-indexeddb/auto";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { installStudyBroker } from "../companion/study-broker";
import { db, newNote, resetWorkspaceData } from "../src/core/db";
import { STUDY_VERSION, newRun } from "../src/study/model";
import { testLocks } from "./helpers/locks";
type Handler = (message?: any) => void;
function port(name: string, url: string, tab = 1, frameId = 0) {
  const messages: Handler[] = [],
    disconnects: Handler[] = [];
  return {
    name,
    sender: { id: "zenrich-test", url, frameId, tab: { id: tab } },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: (fn: Handler) => messages.push(fn) },
    onDisconnect: { addListener: (fn: Handler) => disconnects.push(fn) },
    receive: (m: unknown) => messages.forEach((fn) => fn(m)),
    close: () => disconnects.forEach((fn) => fn()),
  };
}
let removedTab: ((tabId: number) => void) | undefined;
function setup(owner?: { session: string; activeId: string }) {
  let connect!: (p: unknown) => void;
  vi.stubGlobal("chrome", {
    tabs: {
      onRemoved: {
        addListener: (fn: (tabId: number) => void) => {
          removedTab = fn;
        },
      },
    },
    ...(owner
      ? {
          storage: {
            session: {
              get: async () => ({ studyOwner: owner }),
              set: async () => {},
            },
          },
        }
      : {}),
    runtime: {
      id: "zenrich-test",
      onConnect: {
        addListener: (fn: typeof connect) => {
          connect = fn;
        },
      },
    },
  });
  installStudyBroker();
  return connect;
}
const plan = {
  course: "/courses/1",
  chapters: [],
  originChapter: "/courses/1/chapters/2",
  start: 0,
  scope: "course",
  quizzes: true,
};
const pageUrl = "https://www.nnn.ed.nico/courses/1/chapters/2";
const controllerUrl =
  "chrome-extension://zenrich-test/workspace/study-runtime.html";
async function request(p: ReturnType<typeof port>, type: string, data = {}) {
  const id = crypto.randomUUID();
  p.receive({ ...data, id, type });
  await vi.waitFor(() =>
    expect(
      p.postMessage.mock.calls.some(([m]) => m.type === "reply" && m.id === id),
    ).toBe(true),
  );
  return p.postMessage.mock.calls.find(
    ([m]) => m.type === "reply" && m.id === id,
  )![0];
}
async function pair() {
  const connect = setup(),
    controller = port("zenrich.study.controller", controllerUrl),
    page = port("zenrich.study.page", pageUrl);
  connect(controller);
  connect(page);
  await request(controller, "hello", {
    version: STUDY_VERSION,
    session: "session-one",
  });
  await request(page, "hello", { version: STUDY_VERSION });
  const record = (await request(page, "start", { plan })).data;
  return { connect, controller, page, record };
}
beforeEach(async () => {
  vi.stubGlobal("navigator", { locks: testLocks() });
  await db.studyRuns.clear();
});
afterEach(() => vi.unstubAllGlobals());
describe("durable extension ownership", () => {
  it("publishes workspace readiness without starting or revealing a credential", async () => {
    const connect = setup(),
      page = port("zenrich.study.page", pageUrl),
      controller = port("zenrich.study.controller", controllerUrl);
    connect(page);
    expect(
      (await request(page, "hello", { version: STUDY_VERSION })).data.connected,
    ).toBe(false);
    connect(controller);
    await request(controller, "hello", {
      version: STUDY_VERSION,
      session: "ready-session",
    });
    expect(
      page.postMessage.mock.calls.some(
        ([m]) => m.type === "workspace-state" && m.connected,
      ),
    ).toBe(true);
    expect(await db.studyRuns.count()).toBe(0);
    controller.close();
    expect(
      page.postMessage.mock.calls.some(
        ([m]) => m.type === "workspace-state" && !m.connected,
      ),
    ).toBe(true);
  });
  it("retains action pacing across stale saves and new runs", async () => {
    const f = await pair();
    const deadline = Date.now() + 20000;
    f.record.checkpoint.nextActionAt = deadline;
    await request(f.page, "save", { record: f.record });
    f.record.checkpoint.nextActionAt = 0;
    const saved = await request(f.page, "save", { record: f.record });
    expect(saved.data.checkpoint.nextActionAt).toBe(deadline);
    await request(f.page, "pause");
    const started = await request(f.page, "start", { plan });
    expect(started.data.checkpoint.nextActionAt).toBe(deadline);
  });
  it("can stop a paused saved run after the Study page reconnects", async () => {
    const f = await pair();
    await request(f.page, "pause");
    f.page.close();
    const reloaded = port("zenrich.study.page", pageUrl);
    f.connect(reloaded);
    await request(reloaded, "hello", { version: STUDY_VERSION });
    const stopped = await request(reloaded, "stop", { runId: f.record.id });
    expect(stopped.data.status).toBe("stopped");
    expect(stopped.data.checkpoint.resumeAt).toBe(0);
    expect((await db.studyRuns.get(f.record.id))?.status).toBe("stopped");
  });
  it("never downgrades Stop to Pause on a late checkpoint or workspace disconnect", async () => {
    const f = await pair();
    await request(f.page, "stop", { runId: f.record.id });
    f.record.status = "paused";
    expect(
      (await request(f.page, "save", { record: f.record })).error,
    ).toContain("Run stopped");
    f.controller.close();
    await request(f.page, "hello", { version: STUDY_VERSION });
    expect((await db.studyRuns.get(f.record.id))?.status).toBe("stopped");
  });
  it("rejects foreign senders, child frames, wrong workspace and version mismatch", async () => {
    const connect = setup();
    for (const p of [
      port("zenrich.study.page", "https://evil.example"),
      port("zenrich.study.page", pageUrl, 1, 1),
      port(
        "zenrich.study.controller",
        "chrome-extension://other/workspace/index.html",
      ),
    ]) {
      connect(p);
      expect(p.disconnect).toHaveBeenCalledOnce();
    }
    const p = port("zenrich.study.page", pageUrl);
    connect(p);
    expect((await request(p, "hello", { version: "0.1.0" })).error).toContain(
      "Version mismatch",
    );
    expect((await request(p, "start", { plan })).error).toContain("handshake");
  });
  it("requires a workspace and refuses a second Study tab", async () => {
    const connect = setup(),
      p = port("zenrich.study.page", pageUrl);
    connect(p);
    await request(p, "hello", { version: STUDY_VERSION });
    expect((await request(p, "start", { plan })).error).toContain("Preparing");
    const f = await pair(),
      other = port("zenrich.study.page", pageUrl, 2);
    f.connect(other);
    await request(other, "hello", { version: STUDY_VERSION });
    expect((await request(other, "start", { plan })).error).toContain(
      "Another Study tab",
    );
  });
  it("serializes simultaneous starts so only one tab wins", async () => {
    const connect = setup(),
      controller = port("zenrich.study.controller", controllerUrl);
    connect(controller);
    await request(controller, "hello", {
      version: STUDY_VERSION,
      session: "same",
    });
    const a = port("zenrich.study.page", pageUrl, 1),
      b = port("zenrich.study.page", pageUrl, 2);
    connect(a);
    connect(b);
    await Promise.all([
      request(a, "hello", { version: STUDY_VERSION }),
      request(b, "hello", { version: STUDY_VERSION }),
    ]);
    const replies = await Promise.all([
      request(a, "start", { plan }),
      request(b, "start", { plan }),
    ]);
    expect(replies.filter((r) => r.data)).toHaveLength(1);
    expect(replies.filter((r) => r.error)).toHaveLength(1);
  });
  it("keeps attempts across checkpoints and disconnects without losing submission phase", async () => {
    const f = await pair();
    f.page.receive({
      type: "solve",
      id: "solve-one",
      quiz: {
        title: "Practice",
        statement: "2+2?",
        questions: [
          { id: "q1", kind: "single", text: "Choose", options: ["3", "4"] },
        ],
      },
    });
    await vi.waitFor(() =>
      expect(f.controller.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "solve" }),
      ),
    );
    const updated = await request(f.controller, "ai-state", {
      runId: f.record.id,
      request: "solve-one",
      attempt: true,
      message: "Solving",
    });
    expect(updated.data.checkpoint.attempts).toBe(1);
    f.record.checkpoint.phase = "submitting";
    const saved = await request(f.page, "save", { record: f.record });
    expect(saved.data.checkpoint.attempts).toBe(1);
    f.page.close();
    await vi.waitFor(async () =>
      expect((await db.studyRuns.get(f.record.id))?.status).toBe("paused"),
    );
    expect((await db.studyRuns.get(f.record.id))?.checkpoint.phase).toBe(
      "submitting",
    );
    expect((await db.studyRuns.get(f.record.id))?.checkpoint.attempts).toBe(1);
  });
  it("continues expected same-tab navigation but requires explicit resume after a new workspace session", async () => {
    const f = await pair();
    f.record.checkpoint.phase = "navigating";
    f.record.checkpoint.target = "/courses/1/chapters/3";
    await request(f.page, "save", { record: f.record });
    f.page.close();
    const next = port(
      "zenrich.study.page",
      "https://www.nnn.ed.nico/courses/1/chapters/3",
    );
    f.connect(next);
    expect(
      (await request(next, "hello", { version: STUDY_VERSION })).data.resume,
    ).toBe(true);
    f.controller.close();
    const fresh = port("zenrich.study.controller", controllerUrl);
    f.connect(fresh);
    await request(fresh, "hello", {
      version: STUDY_VERSION,
      session: "new-browser",
    });
    expect(
      (await request(next, "hello", { version: STUDY_VERSION })).data.resume,
    ).toBe(false);
  });
});

it("closing the workspace view does not stop the runtime or active Study page", async () => {
  const f = await pair();
  const view = port(
    "zenrich.study.view",
    "chrome-extension://zenrich-test/workspace/index.html",
    7,
  );
  f.connect(view);
  const hello = await request(view, "hello", { version: STUDY_VERSION });
  expect(hello.data.record.id).toBe(f.record.id);
  view.close();
  const status = await request(f.page, "hello", { version: STUDY_VERSION });
  expect(status.data.connected).toBe(true);
  expect((await db.studyRuns.get(f.record.id))?.status).toBe("running");
  expect(
    f.controller.postMessage.mock.calls.some(([m]) => m.type === "cancel"),
  ).toBe(false);
});
it("keeps full source text in the extension while persisting runtime-owned context across page saves", async () => {
  const f = await pair();
  const view = port(
    "zenrich.study.view",
    "chrome-extension://zenrich-test/workspace/index.html",
    7,
  );
  f.connect(view);
  await request(view, "hello", { version: STUDY_VERSION });
  f.page.receive({
    type: "solve",
    id: "evidence",
    quiz: {
      title: "Q",
      statement: "Question",
      questions: [
        { id: "q1", text: "Choose", kind: "single", options: ["a", "b"] },
      ],
    },
  });
  await vi.waitFor(() =>
    expect(f.controller.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "solve", id: "evidence" }),
    ),
  );
  const context = {
    status: "ready",
    sources: [
      {
        id: "lecture",
        title: "Lecture",
        url: "https://www.nnn.ed.nico/courses/1",
      },
    ],
    fingerprint: "abc",
    prompt: "PRIVATE_LECTURE_TEXT",
  };
  const rejected = await request(f.controller, "ai-state", {
    runId: f.record.id,
    request: "stale",
    context,
  });
  expect(rejected.error).toContain("no longer active");
  await request(f.controller, "ai-state", {
    runId: f.record.id,
    request: "evidence",
    context,
  });
  const saved = await request(f.page, "save", { record: f.record });
  expect(saved.data.checkpoint.context.prompt).toBe("");
  expect(
    (await db.studyRuns.get(f.record.id))?.checkpoint.context?.prompt,
  ).toBe("PRIVATE_LECTURE_TEXT");
  expect(JSON.stringify(f.page.postMessage.mock.calls)).not.toContain(
    "PRIVATE_LECTURE_TEXT",
  );
  expect(JSON.stringify(view.postMessage.mock.calls)).toContain(
    "PRIVATE_LECTURE_TEXT",
  );
});
it("only a workspace view can forward temporary keys, and key invalidation cancels work", async () => {
  const f = await pair();
  const entries = [
    {
      id: "primary",
      base: "https://openrouter.ai/api/v1",
      key: "temporary-secret",
    },
  ];
  expect(
    (await request(f.page, "session-keys", { entries })).error,
  ).toBeTruthy();
  const view = port(
    "zenrich.study.view",
    "chrome-extension://zenrich-test/workspace/index.html",
    7,
  );
  f.connect(view);
  await request(view, "hello", { version: STUDY_VERSION });
  await request(view, "session-keys", { entries });
  expect(f.controller.postMessage).toHaveBeenCalledWith({
    type: "session-keys",
    entries,
  });
  expect(JSON.stringify(f.page.postMessage.mock.calls)).not.toContain(
    "temporary-secret",
  );
  expect(JSON.stringify(await db.studyRuns.toArray())).not.toContain(
    "temporary-secret",
  );
  await request(view, "invalidate-key", { profileId: "primary" });
  expect((await db.studyRuns.get(f.record.id))?.status).toBe("stopped");
});

it("refuses duplicate starts and does not allow a stale save to undo Pause", async () => {
  const f = await pair();
  expect((await request(f.page, "start", { plan })).error).toContain("active");
  expect(await db.studyRuns.count()).toBe(1);
  await request(f.page, "pause");
  expect((await request(f.page, "save", { record: f.record })).error).toContain(
    "Run paused",
  );
  expect((await db.studyRuns.get(f.record.id))?.status).toBe("paused");
});
it("preserves the useful failure reason when an idle runtime is closed", async () => {
  const f = await pair();
  f.record.status = "paused";
  f.record.checkpoint.message = "Missing lecture attachment";
  await request(f.page, "save", { record: f.record });
  f.controller.close();
  await request(f.page, "hello", { version: STUDY_VERSION });
  expect((await db.studyRuns.get(f.record.id))?.checkpoint.message).toBe(
    "Missing lecture attachment",
  );
});
it("reconnects an existing runtime after worker suspension and reconciles the same tab", async () => {
  const f = await pair();
  f.record.checkpoint.phase = "submitting";
  f.record.checkpoint.materialUrl = "/courses/1/chapters/2/exercise/3";
  await request(f.page, "save", { record: f.record });
  // Worker suspension loses ports without executing its old disconnect handlers.
  const connect = setup({ session: "session-one", activeId: f.record.id });
  const runtime = port("zenrich.study.controller", controllerUrl);
  connect(runtime);
  await request(runtime, "hello", {
    version: STUDY_VERSION,
    session: "session-one",
  });
  const page = port("zenrich.study.page", pageUrl, 1);
  connect(page);
  const hello = await request(page, "hello", { version: STUDY_VERSION });
  expect(hello.data.resume).toBe(true);
  expect(hello.data.reconcile).toBe(true);
  expect(hello.data.record.checkpoint.phase).toBe("submitting");
  const other = port("zenrich.study.page", pageUrl, 42);
  connect(other);
  expect(
    (await request(other, "hello", { version: STUDY_VERSION })).data.resume,
  ).toBe(false);
});
it("closing the Study tab stops a run even during expected navigation", async () => {
  const f = await pair();
  f.record.checkpoint.phase = "navigating";
  f.record.checkpoint.target = "/courses/1/chapters/3";
  await request(f.page, "save", { record: f.record });
  f.page.close();
  removedTab!(1);
  await vi.waitFor(async () =>
    expect((await db.studyRuns.get(f.record.id))?.status).toBe("paused"),
  );
  expect(f.controller.postMessage).toHaveBeenCalledWith({ type: "cancel" });
});

it.each(["running", "waiting"] as const)(
  "stops an abandoned %s run from the workspace after browser ownership is lost",
  async (status) => {
    const record = newRun({ ...plan, scope: "course" });
    record.status = status;
    record.session = "lost-browser-session";
    record.checkpoint.phase = "submitting";
    record.checkpoint.completed = 7;
    record.checkpoint.resumeAt = Date.now() + 60000;
    await db.studyRuns.add(record);
    const note = newNote();
    await db.notes.add(note);
    const connect = setup(); // No controller, page, or chrome.storage.session owner.
    const view = port(
      "zenrich.study.view",
      "chrome-extension://zenrich-test/workspace/index.html",
    );
    connect(view);
    const hello = await request(view, "hello", { version: STUDY_VERSION });
    expect(hello.data.record).toBeUndefined();
    await expect(resetWorkspaceData()).rejects.toThrow("Stop Study");
    expect(
      (await request(view, "stop", { runId: record.id })).error,
    ).toBeUndefined();
    expect(await db.studyRuns.get(record.id)).toMatchObject({
      status: "stopped",
      checkpoint: { phase: "submitting", completed: 7, resumeAt: 0 },
    });
    expect(await db.notes.get(note.id)).toEqual(note);
    await resetWorkspaceData();
    expect(await db.studyRuns.count()).toBe(0);
    expect(await db.notes.count()).toBe(0);
  },
);

it("stopping an abandoned run never cancels a different active writer", async () => {
  const f = await pair();
  const abandoned = newRun({ ...plan, scope: "course" });
  abandoned.status = "waiting";
  await db.studyRuns.add(abandoned);
  const view = port(
    "zenrich.study.view",
    "chrome-extension://zenrich-test/workspace/index.html",
  );
  f.connect(view);
  await request(view, "hello", { version: STUDY_VERSION });
  await request(view, "stop", { runId: abandoned.id });
  expect((await db.studyRuns.get(abandoned.id))?.status).toBe("stopped");
  expect((await db.studyRuns.get(f.record.id))?.status).toBe("running");
  expect(
    f.controller.postMessage.mock.calls.some(([m]) => m.type === "cancel"),
  ).toBe(false);
  await expect(resetWorkspaceData()).rejects.toThrow("Stop Study");
  await request(view, "stop", { runId: f.record.id });
  expect(f.controller.postMessage).toHaveBeenCalledWith({ type: "cancel" });
  expect((await db.studyRuns.get(f.record.id))?.status).toBe("stopped");
});
