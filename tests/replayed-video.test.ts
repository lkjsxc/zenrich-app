import { JSDOM } from "jsdom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setTimeout as realDelay } from "node:timers/promises";
import { CourseRunner } from "../companion/course-runner";
import { StudyDOM, lessons } from "../companion/study-dom";
import { newRun, type RunCheckpoint } from "../src/study/model";

// A watched video that the student has opened again and left in the middle.
// The page follows Study's own code (read 2026-12-28): with the material
// enlarged, the side list shows icons only, so a row has its title as an
// aria-label and no 視聴済み.
const chapter = "/courses/1/chapters/1";
const titles = ["講義1", "講義2"];
function site(options: { folded?: boolean; marked?: boolean } = {}) {
  const d = new JSDOM("", {
    url: `https://www.nnn.ed.nico${chapter}`,
    pretendToBeVisual: true,
  });
  Object.defineProperty(d.window.HTMLElement.prototype, "innerText", {
    get() {
      return this.textContent;
    },
  });
  d.window.Element.prototype.getClientRects = () =>
    [{ width: 20, height: 20 }] as unknown as DOMRectList;
  const doc = d.window.document;
  const watched = new Set(options.marked === false ? [] : [0]);
  const opened: string[] = [];
  let folded = false;
  doc.body.innerHTML = `<ul aria-label="必修教材リスト"></ul><nav aria-label="ページネーション"><button disabled>次へ</button></nav>`;
  const list = () => {
    const ul = doc.querySelector("ul")!;
    ul.innerHTML = titles
      .map((title, i) =>
        folded
          ? `<li><button aria-label="${title}"></button></li>`
          : `<li><button>${title}</button>${watched.has(i) ? "視聴済み" : ""}</li>`,
      )
      .join("");
    ul.querySelectorAll("button").forEach((b, i) => {
      b.onclick = () => open(i);
    });
  };
  const fold = (on: boolean) => {
    folded = on;
    const toggle = doc.querySelector("#toggle");
    toggle?.setAttribute("aria-label", on ? "縮小する" : "拡大する");
    list();
  };
  const open = (i: number, at = 0) => {
    opened.push(titles[i]);
    doc.querySelector('[role="dialog"]')?.remove();
    d.reconfigure({ url: `https://www.nnn.ed.nico${chapter}/movie/${i + 1}` });
    doc.body.insertAdjacentHTML(
      "beforeend",
      `<div role="dialog" aria-label="教材モーダル"><h3>${titles[i]}</h3><video></video><button id="close" aria-label="閉じる"></button><button id="toggle" aria-label="拡大する"></button></div>`,
    );
    doc.querySelector<HTMLElement>("#close")!.onclick = () => {
      doc.querySelector('[role="dialog"]')!.remove();
      d.reconfigure({ url: `https://www.nnn.ed.nico${chapter}` });
      fold(false);
    };
    doc.querySelector<HTMLElement>("#toggle")!.onclick = () => fold(!folded);
    const video = doc.querySelector("video")!;
    const state = { time: at, paused: true, ended: false };
    Object.defineProperties(video, {
      currentTime: { get: () => state.time },
      paused: { get: () => state.paused },
      ended: { get: () => state.ended },
      readyState: { get: () => 4 },
      play: { value: async () => void (state.paused = false) },
      pause: { value: () => void (state.paused = true) },
    });
    const timer = setInterval(() => {
      if (!video.isConnected) return clearInterval(timer);
      if (state.paused || state.ended) return;
      state.time += 0.25;
      if (state.time < 10) return;
      state.ended = true;
      watched.add(i);
      list();
    }, 250);
  };
  list();
  open(0, 4);
  opened.length = 0;
  if (options.folded) fold(true);
  return { d, doc, opened, fold };
}
async function resume(
  doc: Document,
  checkpoint: Partial<RunCheckpoint>,
  during = () => {},
) {
  const r = newRun({
    course: "/courses/1",
    chapters: [{ path: chapter, title: "第1回" }],
    originChapter: chapter,
    start: 0,
    scope: "chapter",
    quizzes: false,
  });
  Object.assign(r.checkpoint, {
    labels: titles,
    index: 0,
    materialUrl: `${chapter}/movie/1`,
    ...checkpoint,
  });
  const runner = new CourseRunner(
    new StudyDOM(doc),
    async () => Promise.reject(new Error("No AI in this test.")),
    async (saved) => saved,
    () => {},
  );
  const done = runner.run(r, true);
  for (let i = 0; i < 1000 && runner.running; i++) {
    await realDelay(1);
    await vi.advanceTimersByTimeAsync(500);
    during();
  }
  if (runner.running) runner.pause("The test ran out of time.");
  await done;
  return runner.record!;
}
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const phases = ["playing", "video-ended", "advancing", "opening-next"] as const;
for (const folded of [true, false])
  it.each(phases)(
    `goes on from a finished video left in the middle of a replay (${folded ? "enlarged" : "beside the list"}, %s)`,
    async (phase) => {
      const s = site({ folded });
      const r = await resume(s.doc, { phase });
      expect(r.checkpoint.message).toContain("finished");
      expect(r.status).toBe("done");
      expect(s.opened).toEqual(["講義2"]);
      s.d.window.close();
    },
  );

it("keeps a video finished that this run saw finished, without Study's mark", async () => {
  const s = site({ marked: false });
  const r = await resume(s.doc, { phase: "advancing" });
  expect(r.status).toBe("done");
  expect(s.opened).toEqual(["講義2"]);
  s.d.window.close();
});

it("plays on when a video's end was never confirmed", async () => {
  const s = site({ marked: false });
  const r = await resume(s.doc, { phase: "video-ended" });
  expect(r.status).toBe("done");
  expect(s.opened).toEqual(["講義2"]);
  s.d.window.close();
});

it("sees a video finish that the student enlarged while it played", async () => {
  const s = site({ marked: false });
  let enlarged = false;
  const r = await resume(s.doc, { phase: "playing" }, () => {
    if (enlarged) return;
    enlarged = true;
    s.fold(true);
  });
  expect(r.status).toBe("done");
  expect(s.opened).toEqual(["講義2"]);
  s.d.window.close();
});

it("names the materials of a folded list", () => {
  const s = site({ folded: true });
  expect(lessons(s.doc).map((item) => item.label)).toEqual(titles);
  s.d.window.close();
});
