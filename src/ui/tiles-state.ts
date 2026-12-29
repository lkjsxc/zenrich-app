import { useSyncExternalStore } from "react";
import {
  activate,
  addView,
  arrange,
  closePane,
  front,
  isNewView,
  fold,
  maximize,
  migrateLayout,
  moveView,
  newView,
  pageLabel,
  pageView,
  pane,
  paneById,
  paneOfView,
  panes,
  parseLayout,
  removeView,
  replaceView,
  resize,
  retainViews,
  views,
  type LayoutNode,
  type PaneNode,
  type Preset,
  type SplitNode,
  type ViewId,
  type Zone,
} from "../core/tiles";

/**
 * Where a tab opens when nothing says otherwise:
 * - "kind": university pages join the tile that shows pages, Zenrich tools
 *   the tile that shows a tool, so a page stays beside your notes;
 * - "focused": always the tile you are using.
 */
export type OpenWhere = "kind" | "focused";
export interface TileState {
  layout: LayoutNode;
  /** The tile keys and new tabs go to. */
  focus: string;
  openWhere: OpenWhere;
}

export const TILES_KEY = "zenrich-tiles";
/** The save as it was before its first migration, kept once in case of a fault. */
export const TILES_BACKUP_KEY = "zenrich-tiles-before-0.6.7";

const isPlace = (v: ViewId) => pageLabel(v) === null && !isNewView(v);

function load(initial: ViewId): TileState {
  try {
    const saved = localStorage.getItem(TILES_KEY);
    const raw = JSON.parse(saved ?? "null") as {
      layout?: unknown;
      focus?: unknown;
      openWhere?: unknown;
    } | null;
    const migrated = raw && migrateLayout(raw.layout);
    if (
      saved &&
      JSON.stringify(migrated) !== JSON.stringify(raw?.layout) &&
      localStorage.getItem(TILES_BACKUP_KEY) === null
    )
      localStorage.setItem(TILES_BACKUP_KEY, saved);
    const layout = raw && parseLayout(migrated);
    if (layout) {
      const focus =
        typeof raw.focus === "string" && paneById(layout, raw.focus)
          ? raw.focus
          : panes(layout)[0].id;
      return {
        layout,
        focus,
        openWhere: raw.openWhere === "focused" ? "focused" : "kind",
      };
    }
  } catch {
    /* A saved arrangement is a convenience; start fresh. */
  }
  const first = pane([initial]);
  return { layout: first, focus: first.id, openWhere: "kind" };
}

let state: TileState | null = null;
/** The page most recently in front of the focused tile. */
let lastPage: ViewId | null = null;
/** Tiles by most recent focus, for "the tile that shows pages". */
let recent: string[] = [];
const listeners = new Set<() => void>();

function current(): TileState {
  state ??= load("today");
  return state;
}

/**
 * Load the saved arrangement (only before anything is drawn), keeping the
 * views `keep` accepts. A place named in the address is shown.
 */
export function initTiles(
  initial: ViewId | undefined,
  keep: (v: ViewId) => boolean,
) {
  if (state) return;
  const loaded = load(initial ?? "today");
  const layout = retainViews(loaded.layout, keep) ?? pane([initial ?? "today"]);
  state = {
    ...loaded,
    layout,
    focus: paneById(layout, loaded.focus)?.id ?? panes(layout)[0].id,
  };
  if (initial && isPlace(initial)) navigate(initial);
}

function commit(next: Partial<TileState>) {
  const was = current();
  let layout = next.layout ?? was.layout;
  // Most operations rebuild the tree; an equal tree is no change.
  if (
    layout !== was.layout &&
    JSON.stringify(layout) === JSON.stringify(was.layout)
  )
    layout = was.layout;
  let focus = next.focus ?? was.focus;
  if (!paneById(layout, focus)) focus = panes(layout)[0].id;
  if (layout === was.layout && focus === was.focus && !next.openWhere) return;
  state = { ...was, ...next, layout, focus };
  recent = [
    focus,
    ...recent.filter((id) => id !== focus && paneById(layout, id)),
  ];
  const shown = paneById(layout, focus)?.active;
  if (shown && pageLabel(shown) !== null) lastPage = shown;
  try {
    localStorage.setItem(
      TILES_KEY,
      JSON.stringify({ layout, focus, openWhere: state.openWhere }),
    );
  } catch {
    /* The arrangement is a convenience only. */
  }
  listeners.forEach((l) => l());
}

export function useTiles(): TileState {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, current);
}

export const tileState = current;

/** The view in front of the focused tile. */
export function focusedView() {
  const { layout, focus } = current();
  return paneById(layout, focus)?.active ?? panes(layout)[0].active;
}

/** The most recently used tile whose front tab passes `test`. */
function recentTile(
  layout: LayoutNode,
  test: (v: ViewId) => boolean,
): PaneNode | undefined {
  const order = [current().focus, ...recent, ...panes(layout).map((p) => p.id)];
  for (const id of order) {
    const p = paneById(layout, id);
    if (p && test(p.active)) return p;
  }
}

/** The tile a new tab of this kind opens in. */
export function homeTile(view: ViewId, layout = current().layout): string {
  const { openWhere } = current();
  const focus = paneById(layout, current().focus)?.id ?? panes(layout)[0].id;
  if (openWhere === "focused" || panes(layout).length === 1) return focus;
  const page = pageLabel(view) !== null || isNewView(view);
  const focused = paneById(layout, focus);
  // A New tab page in front takes whatever is chosen from it.
  if (focused && isNewView(focused.active)) return focus;
  const same = recentTile(layout, (v) =>
    page ? pageLabel(v) !== null : isPlace(v),
  );
  if (same) return same.id;
  // No tile shows that kind: a tile that holds one, then the focused tile.
  const holds = panes(layout).find((p) =>
    p.tabs.some((t) => (page ? pageLabel(t) !== null : isPlace(t))),
  );
  return holds?.id ?? focus;
}

export function focusTile(id: string) {
  if (paneById(current().layout, id)) commit({ focus: id });
}

/** Bring a tab to the front and give its tile the keys. */
export function select(view: ViewId) {
  const { layout } = current();
  const p = paneOfView(layout, view);
  if (!p) return;
  commit({ layout: front(layout, view), focus: p.id });
}

/**
 * Open a view: shown where it is if already open; otherwise added to `tile`
 * (by default its home tile), in front or in a new tile beside it.
 */
export function open(
  view: ViewId,
  where: { tile?: string; zone?: Zone; replace?: ViewId } = {},
) {
  const { layout } = current();
  if (where.replace && paneOfView(layout, where.replace)) {
    const tile = paneOfView(layout, where.replace)!.id;
    commit({
      layout: front(replaceView(layout, where.replace, view), view),
      focus: tile,
    });
    return;
  }
  if (paneOfView(layout, view)) return select(view);
  const tile =
    where.tile && paneById(layout, where.tile) ? where.tile : homeTile(view);
  const next = addView(layout, tile, view, where.zone ?? "center");
  // While another tile fills the workspace, the one it opened in does instead.
  commit({
    layout: front(next, view),
    focus: paneOfView(next, view)?.id ?? tile,
  });
}

/**
 * The sidebar: a place open somewhere is shown there. Otherwise it takes the
 * place of the Zenrich tool (or New tab page) in front of its tile, as a
 * browser tab follows a link, or joins the tile as a new tab.
 */
export function navigate(place: ViewId) {
  const { layout } = current();
  if (paneOfView(layout, place)) return select(place);
  const tile = paneById(layout, homeTile(place));
  if (tile && !pageLabel(tile.active))
    return open(place, { replace: tile.active });
  open(place, { tile: tile?.id });
}

/** A fresh New tab page in a tile (default: the focused one). */
export function openNewTab(tile?: string, zone: Zone = "center") {
  open(newView(), { tile: tile ?? current().focus, zone });
}

/**
 * "Browser" (the address #/browser, Continue in Browser): show the page in
 * use (`preferred`, else the last one in front), or a New tab page.
 */
export function showBrowser(preferred?: string | null) {
  const { layout } = current();
  const pages = views(layout).filter((v) => pageLabel(v) !== null);
  const want = [preferred ? pageView(preferred) : null, lastPage, pages.at(-1)];
  const view = want.find((v): v is ViewId => !!v && pages.includes(v));
  if (view) return select(view);
  openNewTab(homeTile(newView()));
}

/** Close a tab. An empty workspace keeps one New tab page. */
export function closeView(view: ViewId) {
  const { layout } = current();
  const p = paneOfView(layout, view);
  if (!p) return;
  // Closing the tab in front shows its right neighbour, else its left one.
  let next: LayoutNode | null = layout;
  if (p.active === view && p.tabs.length > 1) {
    const i = p.tabs.indexOf(view);
    next = activate(layout, p.tabs[i + 1] ?? p.tabs[i - 1]);
  }
  next = removeView(next, view);
  if (!next) {
    const fresh = pane([newView()]);
    return commit({ layout: fresh, focus: fresh.id });
  }
  commit({ layout: next });
}

/** Close the tabs of tools that are turned off. */
export function closeHidden(available: (place: ViewId) => boolean) {
  const { layout } = current();
  const kept = retainViews(layout, (v) => !isPlace(v) || available(v));
  commit({ layout: kept ?? pane(["today"]) });
}

export function closeTile(id: string) {
  const next = closePane(current().layout, id);
  if (!next) {
    const fresh = pane([newView()]);
    return commit({ layout: fresh, focus: fresh.id });
  }
  commit({ layout: next });
}

export function moveTab(
  view: ViewId,
  tile: string,
  zone: Zone,
  index?: number,
) {
  const next = moveView(current().layout, view, tile, zone, index);
  commit({ layout: next, focus: paneOfView(next, view)?.id });
}

/**
 * Sizes for the split as it was drawn: a drag that began on an older
 * layout (a tab opened meanwhile) changes nothing.
 */
export function resizeSplit(node: SplitNode, sizes: readonly number[]) {
  commit({ layout: resize(current().layout, node, sizes) });
}

export function setMaximized(id: string, on: boolean) {
  commit({ layout: maximize(current().layout, id, on), focus: id });
}

/** Fold a tile to its strip (keys go to the first open tile), or open it. */
export function setFolded(id: string, on: boolean) {
  const layout = fold(current().layout, id, on);
  const open = panes(layout).find((p) => p.zoom !== "min");
  commit({ layout, focus: on ? (open?.id ?? id) : id });
}

export function applyPreset(preset: Preset, available: (v: ViewId) => boolean) {
  const { layout } = current();
  const arranged = arrange(layout, preset, focusedView(), available);
  commit(arranged);
}

export function setOpenWhere(openWhere: OpenWhere) {
  commit({ openWhere });
}

let synced = false;

/** University opens the workspace asked for, placed once the label is known. */
let inflight = 0;
export async function placing<T>(work: () => Promise<T>) {
  inflight++;
  try {
    return await work();
  } finally {
    inflight--;
  }
}

/**
 * Follow the desktop app's tab list: forget closed pages, and add pages it
 * opened by itself (a page's own new tab, a pop-up window). A page joins the
 * tile that shows pages, in front only when that tile already shows a page
 * or a New tab page, so a tool in front is never covered by surprise. Pages
 * open before the first sync (a reloaded workspace) join behind.
 */
export function reconcilePages(labels: string[], popups: Set<string>) {
  const { layout } = current();
  // Pages already open when the workspace starts are not news.
  const first = !synced;
  synced = true;
  const known = new Set(labels);
  let next =
    retainViews(layout, (v) => {
      const label = pageLabel(v);
      return label === null || known.has(label);
    }) ?? pane([newView()]);
  if (inflight === 0) {
    for (const label of labels) {
      const view = pageView(label);
      if (paneOfView(next, view)) continue;
      const tile = paneById(next, homeTile(view, next)) ?? panes(next)[0];
      const browsing =
        pageLabel(tile.active) !== null || isNewView(tile.active);
      const shown = browsing && !first && !popups.has(label);
      next = addView(next, tile.id, view, "center");
      if (!shown) next = activate(next, tile.active);
    }
  }
  commit({ layout: next });
}

/** For tests: forget everything (the next read loads storage again). */
export function resetTileStore() {
  state = null;
  recent = [];
  lastPage = null;
  synced = false;
}
