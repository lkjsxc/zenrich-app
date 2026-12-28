// The tiled workspace's layout tree. The tree itself comes from lava89lib/tiles
// (the same author's package, shared with lava89 so fixes travel between the
// apps); this module adds what is Zenrich's own: its kinds of tab, presets,
// the larger resize floor and a few safer edges. Pure: no DOM, no storage.
//
// A tab is a view id, and each view appears at most once:
//   "today", "library", …  a Zenrich place (one of each);
//   "page:<label>"         a university page (a native tab, see browser.rs);
//   "new:<id>"             a New tab page.
import {
  pane,
  panes,
  removeView,
  replaceView as swapView,
  resizePair as resizeWeights,
  retainViews as retainKnown,
  paneOfView,
  split,
  views,
  zoomPane,
  type LayoutNode,
  type ViewId,
} from "lava89lib/tiles";

export {
  activate,
  addView,
  beside,
  canFold,
  closePane,
  filled,
  front,
  moveView,
  normalize,
  pane,
  paneOfView,
  panes,
  parseLayout,
  removeView,
  resize,
  split,
  views,
} from "lava89lib/tiles";
export type {
  Dir,
  LayoutNode,
  PaneNode,
  SplitNode,
  ViewId,
  Zone,
} from "lava89lib/tiles";

const uid = () => Math.random().toString(36).slice(2, 10);
export const PAGE = "page:";
export const NEW = "new:";
export const pageView = (label: string): ViewId => PAGE + label;
export const pageLabel = (view: ViewId) =>
  view.startsWith(PAGE) ? view.slice(PAGE.length) : null;
export const newView = (): ViewId => NEW + uid();
export const isNewView = (view: ViewId) => view.startsWith(NEW);

export function paneById(root: LayoutNode, id: string | null | undefined) {
  return panes(root).find((p) => p.id === id);
}

/** Keep only views `keep` accepts, each at most once (first occurrence wins). */
export function retainViews(
  root: LayoutNode,
  keep: (view: ViewId) => boolean,
): LayoutNode | null {
  return retainKnown(root, { has: keep });
}

/**
 * Swaps one tab for another in place (a New tab page becoming what was
 * chosen). When `next` is already open in another tile it moves here, so it
 * is never shown twice.
 */
export function replaceView(
  root: LayoutNode,
  old: ViewId,
  next: ViewId,
): LayoutNode {
  const elsewhere =
    !paneOfView(root, old)?.tabs.includes(next) && paneOfView(root, next);
  const without = elsewhere ? (removeView(root, next) ?? root) : root;
  return swapView(without, old, next);
}

/** Fills the workspace with a tile (ending any other's), or gives it its place again. */
export function maximize(
  root: LayoutNode,
  paneId: string,
  on: boolean,
): LayoutNode {
  return zoomPane(root, paneId, on ? "max" : undefined);
}

/**
 * Folds a tile to its strip, giving its room to the tiles beside it, or
 * opens it again. A tile folds only while a sibling stays open.
 */
export function fold(
  root: LayoutNode,
  paneId: string,
  on: boolean,
): LayoutNode {
  return zoomPane(root, paneId, on ? "min" : undefined);
}

/**
 * Zenrich's pages need more room than lava89's: a tile keeps at least
 * 160 px. lava89lib keeps 120 px (and a quarter of a narrow pair), so
 * the stricter of the two floors applies.
 */
const MIN_PX = 160;

/** Resize only a pair of neighbours, keeping every other size exactly. */
export function resizePair(
  sizes: readonly number[],
  ai: number,
  startA: number,
  startB: number,
  delta: number,
): readonly number[] {
  const pairPx = startA + startB;
  const min = pairPx > 2 * MIN_PX ? MIN_PX : pairPx / 4;
  // Do not jump an already smaller tile to the minimum on its first move.
  const held = Math.min(
    Math.max(delta, Math.min(startA, min) - startA),
    startB - Math.min(startB, min),
  );
  return resizeWeights(sizes, ai, ai + 1, startA, startB, held);
}

/**
 * A saved arrangement from before the shared layout tree: a filled tile was marked
 * `max: true`, now `zoom: "max"`. A folded tile (`zoom: "min"`) stays folded.
 * Zenrich does not stand tabs in a column, so that mark is dropped. Run
 * before parseLayout.
 */
export function migrateLayout(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const v = value as Record<string, unknown>;
  if (v.type === "pane") {
    const { max, zoom, vtabs: _vtabs, ...rest } = v;
    return max === true || zoom === "max"
      ? { ...rest, zoom: "max" }
      : zoom === "min"
        ? { ...rest, zoom: "min" }
        : rest;
  }
  if (v.type === "split" && Array.isArray(v.children))
    return { ...v, children: v.children.map(migrateLayout) };
  return value;
}

export type Preset = "single" | "side" | "study";

/**
 * Arrange the open tabs by a preset. University pages (and New tab pages) go
 * to the left tile; Zenrich places to the right. "study" also opens Library
 * and Planner on the right, one above the other. Returns the layout and the
 * tile to focus (the pages' tile).
 */
export function arrange(
  root: LayoutNode,
  preset: Preset,
  focusView?: ViewId,
  /** Places that may be opened (enabled tools). */
  available: (view: ViewId) => boolean = () => true,
): { layout: LayoutNode; focus: string } {
  const all = views(root);
  const browse = all.filter((v) => pageLabel(v) !== null || isNewView(v));
  const places = all.filter((v) => !browse.includes(v));
  // Each new tile shows the asked-for tab, else one that was in front.
  const fronts = [focusView, ...panes(root).map((p) => p.active)];
  const keep = (tabs: ViewId[], want?: ViewId) =>
    pane(
      tabs,
      [want, ...fronts].find((v): v is ViewId => !!v && tabs.includes(v)) ??
        tabs[0],
    );
  if (
    preset === "single" ||
    (preset === "side" && (!browse.length || !places.length))
  ) {
    const one = keep(all, focusView);
    return { layout: one, focus: one.id };
  }
  if (preset === "side") {
    const left = keep(browse, focusView);
    return {
      layout: split("row", [left, keep(places, focusView)], [0.6, 0.4]),
      focus: left.id,
    };
  }
  const left = keep(browse.length ? browse : [newView()], focusView);
  const [first, second] = ["library", "planner"].filter(available);
  const rest = places.filter((v) => v !== first && v !== second);
  const upper = [...(first ? [first] : []), ...rest];
  if (!upper.length) upper.push("today");
  const top = keep(upper, first);
  const right = second ? split("col", [top, pane([second])], [0.6, 0.4]) : top;
  return {
    layout: split("row", [left, right], [0.6, 0.4]),
    focus: left.id,
  };
}
