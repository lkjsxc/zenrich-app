// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.nnn.ed.nico/courses/1/chapters/1"}
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installStudyBroker } from "../companion/study-broker";
import { StudyDOM } from "../companion/study-dom";
import { mountStudyPanel } from "../companion/study-panel";
import { db } from "../src/core/db";
import { STUDY_VERSION } from "../src/study/model";

type Handler = (message?: any) => void;
const rows = (label: string, items: [string, string][]) =>
  `<ul aria-label="${label}">${items
    .map(([title, status]) => `<li><button>${title}</button>${status}</li>`)
    .join("")}</ul>`;
const materials = (...items: [string, string][]) =>
  rows("必修教材リスト", items);
const modal =
  '<div role="dialog" aria-label="教材モーダル"><button>閉じる</button></div>';
const first = materials(
  ["第１回 導入", "視聴済み"],
  ["第２回 基礎", "視聴済み"],
  ["第３回 応用", ""],
);
let section: ParentNode;

/** Both ends of an extension port. */
function connect(accept: Handler, name: string, url: string) {
  const end = () => ({ message: [] as Handler[], close: [] as Handler[] });
  const [here, there] = [end(), end()];
  const port = (mine: typeof here, other: typeof here) => ({
    name,
    sender: { id: "zenrich-test", url, frameId: 0, tab: { id: 1 } },
    postMessage: (m: unknown) => {
      const copy = structuredClone(m);
      queueMicrotask(() => other.message.forEach((fn) => fn(copy)));
    },
    disconnect: () => other.close.forEach((fn) => fn()),
    onMessage: { addListener: (fn: Handler) => mine.message.push(fn) },
    onDisconnect: { addListener: (fn: Handler) => mine.close.push(fn) },
  });
  accept(port(there, here));
  return port(here, there);
}
const get = <T extends HTMLElement>(id: string) =>
  section.querySelector<T>("#study-" + id)!;
const pressStart = async () => {
  get("run").click();
  await vi.waitFor(() =>
    expect(get<HTMLButtonElement>("run").disabled).toBe(false),
  );
};

beforeEach(async () => {
  Object.defineProperty(HTMLElement.prototype, "innerText", {
    configurable: true,
    get() {
      return this.textContent;
    },
  });
  Element.prototype.getClientRects = () =>
    [{ width: 20, height: 20 }] as unknown as DOMRectList;
  await db.studyRuns.clear();
  history.replaceState(null, "", "/courses/1/chapters/1");
  let accept!: Handler;
  vi.stubGlobal("chrome", {
    runtime: {
      id: "zenrich-test",
      onConnect: { addListener: (fn: Handler) => (accept = fn) },
      connect: ({ name }: { name: string }) =>
        connect(accept, name, location.href),
    },
  });
  installStudyBroker();
  connect(
    accept,
    "zenrich.study.controller",
    "chrome-extension://zenrich-test/workspace/study-runtime.html",
  ).postMessage({
    type: "hello",
    id: "1",
    version: STUDY_VERSION,
    session: "one",
  });
  document.body.innerHTML = first;
  const shadow = document.createElement("div").attachShadow({ mode: "open" });
  shadow.innerHTML = '<div id="study-pane"></div>';
  section = shadow;
  mountStudyPanel(shadow);
  await vi.waitFor(() =>
    expect(get<HTMLButtonElement>("run").disabled).toBe(false),
  );
  get<HTMLSelectElement>("scope").value = "chapter";
});
afterEach(() => {
  get("pause").click();
  vi.unstubAllGlobals();
});

it("does not apply another chapter's starting point to the open chapter", async () => {
  expect(get<HTMLSelectElement>("start").value).toBe("2");
  // Study moves to the next chapter in the same document.
  history.pushState(null, "", "/courses/1/chapters/2");
  document.body.innerHTML = materials(["第１回 演習", ""], ["第２回 演習", ""]);
  await pressStart();
  // Before the fix this run is already "done", with nothing processed.
  expect(
    (await db.studyRuns.toArray()).map((r) => [r.plan.start, r.status]),
  ).toEqual([]);
  expect(get("status").textContent).toContain("material list changed");
  expect(get("start").textContent).toContain("第１回 演習");
  get("run").click();
  await vi.waitFor(async () =>
    expect((await db.studyRuns.toArray())[0]?.plan).toMatchObject({
      originChapter: "/courses/1/chapters/2",
      start: 0,
    }),
  );
});

it("keeps the chosen starting point when it closes an open material", async () => {
  document.body.innerHTML =
    materials(["第１回 導入", ""], ["第２回 基礎", ""]) + modal;
  get("refresh").click();
  get<HTMLSelectElement>("start").value = "1";
  document.querySelector<HTMLElement>('[role="dialog"] button')!.onclick = () =>
    document.querySelector('[role="dialog"]')!.remove();
  get("run").click();
  await vi.waitFor(async () =>
    expect((await db.studyRuns.toArray())[0]?.plan.start).toBe(1),
  );
});

it("lists an unsubmitted report whose title contains a status word", () => {
  document.body.innerHTML = rows("レポートリスト", [
    ["合格体験記を読んで", "未提出"],
    ["第１回レポート", "提出済み"],
    ["第２回レポート", "不合格"],
  ]);
  expect(new StudyDOM().reports().map((r) => r.title)).toEqual([
    "合格体験記を読んで",
    "第２回レポート",
  ]);
});

it("still leaves out a submitted report whose status is inside its button", () => {
  document.body.innerHTML = rows("レポートリスト", [
    ["第１回レポート 提出済み", ""],
    ["第２回レポート 未提出", ""],
  ]);
  expect(new StudyDOM().reports().map((r) => r.title)).toEqual([
    "第２回レポート 未提出",
  ]);
});

it("checks a changed side list before closing the open material", async () => {
  document.body.innerHTML = materials(["第１回 新章", ""]) + modal;
  const close = vi.fn(() =>
    document.querySelector('[role="dialog"]')!.remove(),
  );
  document.querySelector<HTMLElement>('[role="dialog"] button')!.onclick =
    close;
  await pressStart();
  expect(await db.studyRuns.toArray()).toEqual([]);
  expect(close).not.toHaveBeenCalled();
});
