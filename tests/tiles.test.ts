// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import {
  addView,
  arrange,
  closePane,
  front,
  maximize,
  moveView,
  normalize,
  pane,
  panes,
  paneOfView,
  parseLayout,
  replaceView,
  resizePair,
  split,
  views,
  type LayoutNode,
} from "../src/core/tiles";
import {
  closeView,
  focusTile,
  navigate,
  open,
  reconcilePages,
  resetTileStore,
  setOpenWhere,
  tileState,
  resizeSplit,
  TILES_BACKUP_KEY,
  TILES_KEY,
} from "../src/ui/tiles-state";

const shape = (n: LayoutNode): unknown =>
  n.type === "pane"
    ? n.tabs.map((t) => (t === n.active ? `[${t}]` : t)).join(" ")
    : { [n.dir]: n.children.map(shape) };

it("splits a tile at an edge and joins a third tile at an equal share", () => {
  const a = pane(["today"]);
  let root: LayoutNode = addView(a, a.id, "library", "right");
  expect(shape(root)).toEqual({ row: ["[today]", "[library]"] });
  root = addView(root, a.id, "planner", "right");
  expect(shape(root)).toEqual({ row: ["[today]", "[planner]", "[library]"] });
  if (root.type !== "split") throw new Error("split expected");
  expect(root.sizes.map((s) => s.toFixed(3))).toEqual([
    "0.333",
    "0.333",
    "0.333",
  ]);
  root = addView(root, a.id, "review", "bottom");
  expect(shape(root)).toEqual({
    row: [{ col: ["[today]", "[review]"] }, "[planner]", "[library]"],
  });
});

it("moves a tab between tiles, reorders it and drops empty tiles", () => {
  const a = pane(["today", "page:1", "page:2"], "page:1");
  const b = pane(["library"]);
  let root: LayoutNode = split("row", [a, b]);
  root = moveView(root, "page:2", b.id, "center", 0);
  expect(shape(root)).toEqual({ row: ["today [page:1]", "[page:2] library"] });
  // Reorder inside a tile.
  root = moveView(root, "today", a.id, "center", 2);
  expect(shape(root)).toEqual({ row: ["page:1 [today]", "[page:2] library"] });
  // Moving the last tab out of a tile removes the tile.
  root = moveView(root, "library", a.id, "center");
  root = moveView(root, "page:2", a.id, "left");
  expect(shape(root)).toEqual({ row: ["[page:2]", "page:1 today [library]"] });
  // A tile's only tab dropped on its own edge stays put.
  const lone = panes(root)[0];
  expect(moveView(root, "page:2", lone.id, "right")).toEqual(root);
});

it("flattens nested splits of the same direction and keeps their shares", () => {
  const inner = split("row", [pane(["a"]), pane(["b"])], [0.5, 0.5]);
  const root = normalize(split("row", [inner, pane(["c"])], [0.5, 0.5]))!;
  expect(shape(root)).toEqual({ row: ["[a]", "[b]", "[c]"] });
  if (root.type !== "split") throw new Error("split expected");
  expect(root.sizes).toEqual([0.25, 0.25, 0.5]);
});

it("closes tiles and keeps only one maximized tile", () => {
  const a = pane(["a"]),
    b = pane(["b"]),
    c = pane(["c"]);
  let root: LayoutNode = split("row", [a, b, c]);
  root = maximize(root, b.id, true);
  root = maximize(root, c.id, true);
  expect(
    panes(root)
      .filter((p) => p.zoom === "max")
      .map((p) => p.tabs[0]),
  ).toEqual(["c"]);
  // Bringing forward a tab of another tile maximizes that tile instead.
  root = front(root, "a");
  expect(panes(root).find((p) => p.zoom === "max")?.tabs).toEqual(["a"]);
  root = closePane(closePane(root, b.id)!, c.id)!;
  // A lone tile is never maximized.
  expect(root).toMatchObject({ type: "pane", tabs: ["a"] });
  expect("zoom" in root).toBe(false);
});

it("replaces a New tab page with what was chosen, moving an open one", () => {
  const a = pane(["today", "new:x"], "new:x");
  const b = pane(["library"]);
  const root = replaceView(split("row", [a, b]), "new:x", "library");
  expect(shape(root)).toBe("today [library]");
  // Within one tile the New tab page simply gives way.
  const one = pane(["new:y", "library"], "new:y");
  expect(shape(replaceView(one, "new:y", "library"))).toBe("[library]");
});

it("resizes only the dragged pair, never below a minimum", () => {
  expect(resizePair([0.5, 0.25, 0.25], 1, 250, 250, 50)).toEqual([
    0.5, 0.3, 0.2,
  ]);
  // 500px of pair: the right tile stops at 160px.
  const [, a, b] = resizePair([0.5, 0.25, 0.25], 1, 250, 250, 400);
  expect(a / (a + b)).toBeCloseTo(340 / 500);
  // A 300px pair (a nested split on a narrow window): lava89lib's 120px
  // floor is the stricter one there.
  const [c, d] = resizePair([0.5, 0.5], 0, 150, 150, -400);
  expect(c * 300).toBeCloseTo(120);
  expect(d * 300).toBeCloseTo(180);
  // A tile already below the floor does not jump to it.
  expect(resizePair([0.1, 0.9], 0, 50, 450, -10)).toEqual([0.1, 0.9]);
});

it("reads stored layouts defensively", () => {
  expect(parseLayout(null)).toBeNull();
  expect(
    parseLayout({ type: "split", id: "s", dir: "diagonal", children: [] }),
  ).toBeNull();
  const read = parseLayout({
    type: "split",
    id: "s",
    dir: "row",
    sizes: ["x", 2],
    children: [
      { type: "pane", id: "a", tabs: ["today", "today"], active: "gone" },
      { type: "pane", id: "b", tabs: [] },
    ],
  });
  expect(read).toMatchObject({
    type: "pane",
    tabs: ["today"],
    active: "today",
  });
});

it("arranges open tabs by preset: pages left, tools right", () => {
  const root = pane(["today", "page:1", "library", "page:2"], "page:2");
  expect(shape(arrange(root, "side").layout)).toEqual({
    row: ["page:1 [page:2]", "[today] library"],
  });
  const study = arrange(root, "study", "page:2", (v) => v !== "planner");
  expect(shape(study.layout)).toEqual({
    row: ["page:1 [page:2]", "[library] today"],
  });
  expect(views(arrange(root, "single").layout)).toHaveLength(4);
});

beforeEach(() => {
  localStorage.clear();
  resetTileStore();
});

function seed(layout: LayoutNode, focus: string) {
  localStorage.setItem(TILES_KEY, JSON.stringify({ layout, focus }));
  resetTileStore();
}

it("opens pages in the tile that shows a page, and tools in the tile that shows a tool", () => {
  const tools = pane(["today"]);
  const pages = pane(["page:1"]);
  seed(split("row", [tools, pages]), tools.id);
  open("page:2");
  expect(paneOfView(tileState().layout, "page:2")?.id).toBe(pages.id);
  expect(tileState().focus).toBe(pages.id);
  // The sidebar: from the page, Library takes Today's place in the tool tile.
  navigate("library");
  expect(shape(tileState().layout)).toEqual({
    row: ["[library]", "page:1 [page:2]"],
  });
  // An open tool is shown where it is.
  focusTile(pages.id);
  navigate("library");
  expect(tileState().focus).toBe(tools.id);
  // "In the tile I'm using" opens everything in the focused tile.
  setOpenWhere("focused");
  open("planner");
  expect(paneOfView(tileState().layout, "planner")?.id).toBe(tools.id);
  focusTile(pages.id);
  open("review");
  expect(paneOfView(tileState().layout, "review")?.id).toBe(pages.id);
});

it("follows the desktop app: closed pages leave, new pages join behind a tool", () => {
  const tile = pane(["today", "page:1"], "today");
  seed(tile, tile.id);
  // The first sync only takes stock.
  reconcilePages(["1", "2"], new Set());
  expect(shape(tileState().layout)).toBe("[today] page:1 page:2");
  reconcilePages(["1", "2", "3"], new Set());
  expect(shape(tileState().layout)).toBe("[today] page:1 page:2 page:3");
  open("page:1");
  // In front of a page, a page the page opened comes forward.
  reconcilePages(["1", "2", "3", "4"], new Set());
  expect(shape(tileState().layout)).toBe("today page:1 page:2 page:3 [page:4]");
  reconcilePages(["2"], new Set());
  expect(shape(tileState().layout)).toBe("[today] page:2");
});

it("reads a save from before the shared layout tree: a maximized tile stays maximized", () => {
  const old = {
    type: "split",
    id: "s",
    dir: "row",
    sizes: [0.6, 0.4],
    children: [
      { type: "pane", id: "t-a", tabs: ["page:1"], active: "page:1" },
      {
        type: "split",
        id: "s2",
        dir: "col",
        sizes: [0.5, 0.5],
        children: [
          { type: "pane", id: "t-b", tabs: ["library"], max: true },
          // A folded tile stays folded; Zenrich never stands tabs in a column.
          {
            type: "pane",
            id: "t-c",
            tabs: ["planner"],
            zoom: "min",
            vtabs: true,
          },
        ],
      },
    ],
  };
  const saved = JSON.stringify({ layout: old, focus: "t-b" });
  localStorage.setItem(TILES_KEY, saved);
  resetTileStore();
  const { layout, focus } = tileState();
  expect(focus).toBe("t-b");
  expect(panes(layout).map((p) => [p.id, p.zoom, "vtabs" in p])).toEqual([
    ["t-a", undefined, false],
    ["t-b", "max", false],
    ["t-c", "min", false],
  ]);
  expect(localStorage.getItem(TILES_BACKUP_KEY)).toBe(saved);
  // A lone tile is never maximized; a malformed save starts fresh.
  for (const [layout, tabs] of [
    [{ type: "pane", id: "t-z", tabs: ["today"], max: true }, ["today"]],
    [{ type: "pane", id: 7, tabs: "today" }, ["today"]],
  ] as const) {
    localStorage.setItem(TILES_KEY, JSON.stringify({ layout }));
    resetTileStore();
    expect(tileState().layout).toMatchObject({ type: "pane", tabs });
    expect("zoom" in tileState().layout).toBe(false);
  }
  // The first backup is kept.
  expect(localStorage.getItem(TILES_BACKUP_KEY)).toBe(saved);
});

it("resizes only the split that was drawn", () => {
  const a = pane(["today"]),
    b = pane(["library"]);
  seed(split("row", [a, b], [0.5, 0.5]), a.id);
  const drawn = tileState().layout;
  if (drawn.type !== "split") throw new Error("split expected");
  resizeSplit(drawn, [0.7, 0.3]);
  expect(tileState().layout).toMatchObject({ sizes: [0.7, 0.3] });
  // The drawn split is now an older one: a drag that began on it changes nothing.
  resizeSplit(drawn, [0.2, 0.8]);
  expect(tileState().layout).toMatchObject({ sizes: [0.7, 0.3] });
  const now = tileState().layout;
  if (now.type !== "split") throw new Error("split expected");
  resizeSplit(now, [0.4, 0.6]);
  expect(tileState().layout).toMatchObject({ sizes: [0.4, 0.6] });
});

it("keeps a New tab page when the last tab closes", () => {
  const tile = pane(["today"]);
  seed(tile, tile.id);
  closeView("today");
  expect(tileState().layout).toMatchObject({ type: "pane" });
  expect(views(tileState().layout)[0]).toMatch(/^new:/);
});
