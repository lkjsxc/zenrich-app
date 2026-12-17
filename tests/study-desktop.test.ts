import "fake-indexeddb/auto";
import { JSDOM } from "jsdom";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createTabRunner } from "../companion/tab-runner";
import { newRun, type RunRecord } from "../src/study/model";

// The desktop app evaluates the runner in an isolated world and forwards
// JSON (browser/study.rs). This fake forwards the same JSON in-process.
const native = vi.hoisted(() => ({
  handle: (_command: string, _args?: any): Promise<unknown> => {
    throw new Error("no native fake");
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: any) => native.handle(command, args),
}));

const LABEL = "university-tab-7";
function page(
  items: { label: string; done?: boolean }[],
  url = "https://www.nnn.ed.nico/courses/1/chapters/2",
) {
  const d = new JSDOM("", {
    url,
    pretendToBeVisual: true,
  });
  Object.defineProperty(d.window.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
  });
  d.window.Element.prototype.getClientRects = () =>
    [{ width: 20, height: 20 }] as unknown as DOMRectList;
  d.window.document.body.innerHTML = `<a href="/courses/1">Synthetic course</a><a href="/courses/1/chapters/2">Two</a><a href="/courses/1/chapters/3">Three</a><ul aria-label="必修教材リスト">${items
    .map(
      (i) => `<li><button>${i.label}</button>${i.done ? "視聴済み" : ""}</li>`,
    )
    .join("")}</ul>`;
  return d;
}
const unwrap = (raw: string) => {
  const value = JSON.parse(raw);
  if ("error" in value) throw value.error;
  return value.ok;
};
function fakeNative(doc: Document) {
  const tab = {
    doc,
    world: undefined as ReturnType<typeof createTabRunner> | undefined,
    lost: false,
    closed: false,
    sent: [] as any[],
  };
  native.handle = async (command, args) => {
    const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));
    switch (command) {
      case "study_attach":
        if (tab.closed) throw "Browser is closed.";
        if (tab.lost) {
          tab.world = undefined;
          tab.lost = false;
        }
        tab.world ??= createTabRunner(tab.doc);
        return unwrap(await tab.world.call({ type: "hello" }));
      case "study_send":
        tab.sent.push(json(args.message));
        if (!tab.world || tab.lost || tab.closed)
          throw "The Study page changed. Your saved position is kept.";
        return unwrap(await tab.world.call(json(args.message)));
      case "study_take":
        if (tab.closed) return { closed: true };
        if (!tab.world || tab.lost) return { lost: true };
        return json(tab.world.take());
      case "study_detach":
        tab.world = undefined;
        return null;
      case "browser_views":
        return {
          tabs: tab.closed
            ? []
            : [
                {
                  label: LABEL,
                  kind: "tab",
                  address: "",
                  title: "",
                  loading: false,
                  status: "",
                },
              ],
          active: LABEL,
        };
    }
    throw `unexpected ${command}`;
  };
  return tab;
}
async function until<T>(read: () => Promise<T | undefined> | T | undefined) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("condition not reached");
}

describe("tab runner protocol", () => {
  it("reads the chapter and rejects unknown or invalid requests", async () => {
    const runner = createTabRunner(
      page([{ label: "Video", done: true }, { label: "Quiz" }]).window.document,
    );
    expect(unwrap(await runner.call({ type: "inspect" }))).toMatchObject({
      course: "/courses/1",
      chapter: "/courses/1/chapters/2",
      courseTitle: "Synthetic course",
      materialOpen: false,
      items: [
        { label: "Video", index: 0, complete: true },
        { label: "Quiz", index: 1, complete: false },
      ],
    });
    expect(JSON.parse(await runner.call({ type: "eval" }))).toEqual({
      error: "Unknown runner request.",
    });
    expect(
      JSON.parse(await runner.call({ type: "start", record: { id: "x" } })),
    ).toHaveProperty("error");
    expect(
      unwrap(await runner.call({ type: "reply", id: "unknown", data: 1 })),
    ).toEqual({ stale: true });
  });

  it("turns checkpoints into correlated requests and keeps only the latest progress", async () => {
    const doc = page([{ label: "Video" }]).window.document;
    const runner = createTabRunner(doc);
    const record: RunRecord = newRun({
      course: "/courses/1",
      originChapter: "/courses/1/chapters/2",
      chapters: [{ path: "/courses/1/chapters/2", title: "Two" }],
      start: 0,
      scope: "chapter",
      quizzes: false,
    });
    // Saved past the last material: the run only confirms it is finished.
    record.checkpoint.labels = ["Video"];
    record.checkpoint.index = 1;
    unwrap(await runner.call({ type: "start", record }));
    const saves: RunRecord[] = [];
    let progress: any;
    await until(async () => {
      const { events } = runner.take();
      expect(events.filter((e) => e.type === "progress").length).toBeLessThan(
        2,
      );
      for (const event of events) {
        if (event.type === "progress") progress = event;
        if (event.type === "save") {
          saves.push(event.record);
          unwrap(
            await runner.call({
              type: "reply",
              id: event.id,
              data: event.record,
            }),
          );
        }
      }
      return !runner.runner.running && progress?.record.status === "done";
    });
    expect(saves.at(-1)?.status).toBe("done");
    expect(new Set(saves.map((s) => s.id))).toEqual(new Set([record.id]));
  });
});

describe("desktop Study controller", () => {
  let study: typeof import("../src/study/desktop");
  let core: typeof import("../src/core/db");
  beforeEach(async () => {
    vi.resetModules();
    core = await import("../src/core/db");
    await core.db.studyRuns.clear();
    study = await import("../src/study/desktop");
  });
  afterEach(async () => {
    await study.resetDesktopStudy();
  });

  it("runs a chapter in the tab and saves progress under a desktop session", async () => {
    const tab = fakeNative(
      page([
        { label: "Intro", done: true },
        { label: "Video", done: true },
      ]).window.document,
    );
    await study.selectTab(LABEL);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    const record = await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.status === "done" ? r : undefined;
    });
    expect(record.session).toMatch(/^desktop-/);
    expect(record.tabId).toBe(7);
    expect(record.plan.quizzes).toBe(false);
    expect(record.checkpoint.skipped).toBe(2);
    await until(() => !study.desktopStudyState().active);
    // Only data crossed into the page: requests the runner understands.
    expect(new Set(tab.sent.map((m) => m.type))).toEqual(
      new Set(["inspect", "prepare", "start", "reply"]),
    );
  });

  it("attaches again after a planned navigation and resumes at its target", async () => {
    const tab = fakeNative(page([{ label: "Video" }]).window.document);
    // A course run first reads the chapter list on the course page.
    await study.startDesktopRun(LABEL, { scope: "course", start: 0 });
    await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.checkpoint.phase === "discovering" &&
        r.checkpoint.target === "/courses/1"
        ? r
        : undefined;
    });
    await until(() => !study.desktopStudyState().running);
    expect(study.desktopStudyState().active).toBe(true);
    // The page navigated: the old world's globals are gone.
    tab.doc = page([], "https://www.nnn.ed.nico/courses/1").window.document;
    tab.lost = true;
    const record = await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.plan.chapters.length ? r : undefined;
    });
    expect(record.plan.chapters.map((c) => c.path)).toEqual([
      "/courses/1/chapters/2",
      "/courses/1/chapters/3",
    ]);
    expect(record.checkpoint).toMatchObject({
      phase: "navigating",
      target: "/courses/1/chapters/2",
    });
    expect(record.status).toBe("running");
    expect(tab.sent.filter((m) => m.type === "start")).toHaveLength(2);
    await study.haltDesktopRun(false);
  });

  it("pauses when the page reloads outside a planned navigation", async () => {
    const tab = fakeNative(page([{ label: "Video" }]).window.document);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    // The runner opens the material and waits for Study to show it.
    await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.checkpoint.phase === "opening";
    });
    tab.lost = true;
    const record = await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.status === "paused" ? r : undefined;
    });
    expect(record.checkpoint.message).toMatch(/reloaded or changed/);
    expect(study.desktopStudyState().active).toBe(false);
  });

  it("resumes right after a pause without a second runner or loop", async () => {
    const tab = fakeNative(page([{ label: "Video" }]).window.document);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.checkpoint.phase === "opening";
    });
    await study.haltDesktopRun(false);
    const [paused] = await core.db.studyRuns.toArray();
    await study.resumeDesktopRun(LABEL, paused.id);
    const resumed = await until(async () => {
      const r = await core.db.studyRuns.get(paused.id);
      return r?.status === "running" &&
        r.checkpoint.message.includes("Checking Study")
        ? r
        : undefined;
    });
    expect(resumed.checkpoint.completed).toBe(0);
    expect(tab.world?.runner.running).toBe(true);
    expect(tab.sent.filter((m) => m.type === "start")).toHaveLength(2);
    await study.haltDesktopRun(true);
    await until(async () =>
      (await core.db.studyRuns.get(paused.id))?.status === "stopped"
        ? true
        : undefined,
    );
  });

  it("pauses when the tab is closed and can stop the saved run", async () => {
    const tab = fakeNative(page([{ label: "Video" }]).window.document);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    tab.closed = true;
    const record = await until(async () => {
      const [r] = await core.db.studyRuns.toArray();
      return r?.status === "paused" ? r : undefined;
    });
    expect(record.checkpoint.message).toMatch(/tab closed/);
    await study.stopSavedRun(record.id);
    expect((await core.db.studyRuns.get(record.id))?.status).toBe("stopped");
  });

  it("refuses a page that already ran ahead of a paused run", async () => {
    fakeNative(page([{ label: "Video" }]).window.document);
    await study.startDesktopRun(LABEL, { scope: "chapter", start: 0 });
    await study.haltDesktopRun(false);
    const [paused] = await core.db.studyRuns.toArray();
    expect(paused.status).toBe("paused");
    // A late save from the page cannot set the run running again.
    const late = structuredClone(paused);
    late.status = "running";
    const { mergeCheckpoint } = await import("../src/study/checkpoint");
    expect(() => mergeCheckpoint(paused, late)).toThrow(/Run paused/);
  });

  it("marks runs left running by an earlier app session as paused", async () => {
    const stale = newRun({
      course: "/courses/1",
      originChapter: "/courses/1/chapters/2",
      chapters: [],
      start: 0,
      scope: "chapter",
      quizzes: false,
    });
    stale.status = "running";
    stale.session = "desktop-earlier";
    const extension = { ...structuredClone(stale), id: crypto.randomUUID() };
    extension.session = "extension-session";
    await core.db.studyRuns.bulkPut([stale, extension]);
    await study.recoverDesktopRuns();
    expect((await core.db.studyRuns.get(stale.id))?.status).toBe("paused");
    // Runs owned by the Edge extension are left to the extension.
    expect((await core.db.studyRuns.get(extension.id))?.status).toBe("running");
  });
});
