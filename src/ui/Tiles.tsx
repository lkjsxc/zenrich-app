import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  AppWindow,
  Columns2,
  Ellipsis,
  FoldHorizontal,
  FoldVertical,
  Maximize2,
  Minimize2,
  Plus,
  Rows2,
  SquareArrowRight,
  UnfoldHorizontal,
  UnfoldVertical,
  VolumeX,
  X,
} from "lucide-react";
import {
  browserAction,
  isDesktop,
  onBrowserShortcut,
  type BrowserShortcut,
  type UniversityBrowserView,
} from "../core/desktop-browser";
import { cycle, shortcutFor, tabTitle } from "../core/browser-tabs";
import { describeBrowserError } from "../core/browser-notice";
import {
  canFold,
  filled,
  isNewView,
  pageLabel,
  pageView,
  paneById,
  paneOfView,
  panes,
  resizePair,
  views,
  type LayoutNode,
  type PaneNode,
  type SplitNode,
  type ViewId,
  type Zone,
} from "../core/tiles";
import {
  closeTile,
  closeView,
  focusTile,
  moveTab,
  openNewTab,
  reconcilePages,
  resizeSplit,
  select,
  setFolded,
  setMaximized,
  tileState,
  useTiles,
} from "./tiles-state";
import {
  refreshBrowser,
  schedulePlacement,
  useCoversBrowser,
  useUniversityBrowser,
  type BrowserState,
} from "./browser-state";
import { TabIcon } from "./BrowserTabs";
import { tabHeard } from "./TabVolume";
import { popupMenu } from "./native-menu";
import { NewTabPage, PageTile } from "./Browser";
import { isPlace, placeIcon, placeNames } from "./places";
import { useApp } from "./context";

interface Env {
  /** One tile is shown at this width: no splits, drags or resizing. */
  compact: boolean;
  /** The narrow-screen navigation button, at the start of the first tile. */
  menu?: ReactNode;
  renderPlace: (place: ViewId) => ReactNode;
  footer: ReactNode;
  pages: Map<string, UniversityBrowserView>;
  startDrag: (e: React.PointerEvent, view: ViewId) => void;
  onError: (message: string) => void;
}
const EnvContext = createContext<Env>(null!);

/** The id of a tab's button: pages keep `tab-<label>` (the desktop fixture finds them so). */
export const tabId = (view: ViewId) =>
  "tab-" + (pageLabel(view) ?? view.replace(":", "-"));

/** Close a tab; a university page closes in the desktop app too. */
function closeTab(view: ViewId, onError?: (message: string) => void) {
  const label = pageLabel(view);
  closeView(view);
  if (label)
    void browserAction(label, "close")
      .catch((e) => onError?.(describeBrowserError(String(e))))
      .finally(refreshBrowser);
}

/** Select a tab: a page becomes the desktop app's active tab; a pop-up window comes forward. */
function selectTab(
  view: ViewId,
  pages: Map<string, UniversityBrowserView>,
  onError?: (message: string) => void,
  action: "activate" | "focus" = "activate",
) {
  const label = pageLabel(view);
  const page = label ? pages.get(label) : undefined;
  if (page?.kind !== "popup") select(view);
  if (label && page)
    void browserAction(label, action)
      .catch((e) => onError?.(describeBrowserError(String(e))))
      .finally(refreshBrowser);
}

function describe(view: ViewId, pages: Map<string, UniversityBrowserView>) {
  if (isPlace(view)) {
    const Icon = placeIcon(view);
    return {
      title: placeNames[view],
      icon: <Icon size={15} aria-hidden="true" />,
    };
  }
  const label = pageLabel(view);
  if (label) {
    const page = pages.get(label);
    return page
      ? {
          title: tabTitle(page),
          icon: <TabIcon view={page} />,
          silent: tabHeard(page) === 0,
          popup: page.kind === "popup",
        }
      : {
          title: "Opening…",
          icon: (
            <span className="browser-spinner" role="img" aria-label="Loading" />
          ),
        };
  }
  return { title: "New tab", icon: <Plus size={15} aria-hidden="true" /> };
}

/**
 * The tiled workspace: tiles side by side or stacked, each with its own
 * tabs. Zenrich tools, university pages and New tab pages are all tabs.
 * Under 801px one tile shows every tab (the arrangement is kept for wider
 * windows).
 */
export function Workspace({
  compact,
  menu,
  renderPlace,
  footer,
  onError,
}: {
  compact: boolean;
  menu?: ReactNode;
  renderPlace: (place: ViewId) => ReactNode;
  footer: ReactNode;
  onError: (message: string) => void;
}) {
  const { layout, focus } = useTiles();
  const browser = useUniversityBrowser();
  const desktop = isDesktop();
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!desktop || !browser.ready || browser.unavailable) return;
    reconcilePages(
      browser.tabs.map((t) => t.label),
      new Set(
        browser.tabs.filter((t) => t.kind === "popup").map((t) => t.label),
      ),
    );
  }, [browser, desktop]);
  useBrowserShortcuts(browser, onError);
  const drag = useTabDrag(area, !compact);
  // Tiles move without resizing (a split, a closed neighbour): place pages again.
  useLayoutEffect(() => schedulePlacement());
  const pages = new Map(browser.tabs.map((t) => [t.label, t]));
  const root: LayoutNode = compact
    ? {
        type: "pane",
        id: focus,
        tabs: views(layout),
        active: paneById(layout, focus)?.active ?? panes(layout)[0].active,
      }
    : (filled(layout) ?? layout);
  return (
    <EnvContext.Provider
      value={{
        compact,
        menu,
        renderPlace,
        footer,
        pages,
        startDrag: drag.start,
        onError,
      }}
    >
      <div
        className="tiles"
        ref={area}
        data-dragging={drag.state ? true : undefined}
      >
        <Node node={root} first />
        {drag.state?.drop && (
          <div
            className={
              "tile-drop" + (drag.state.drop.index !== undefined ? " bar" : "")
            }
            aria-hidden="true"
            style={drag.state.drop.rect}
          />
        )}
      </div>
    </EnvContext.Provider>
  );
}

function Node({
  node,
  first,
  upright,
}: {
  node: LayoutNode;
  first?: boolean;
  /** In a row, a folded tile stands upright as a narrow strip. */
  upright?: boolean;
}) {
  return node.type === "pane" ? (
    <Tile node={node} first={first} upright={upright} />
  ) : (
    <Split node={node} first={first} />
  );
}

const folded = (node: LayoutNode) =>
  node.type === "pane" && node.zoom === "min";

/** Keyboard resizing moves a divider by this share of the pair. */
const KEY_STEP = 0.04;

function Split({ node, first }: { node: SplitNode; first?: boolean }) {
  const [live, setLive] = useState<readonly number[] | null>(null);
  const sizes = live ?? node.sizes;
  const cells = useRef<(HTMLDivElement | null)[]>([]);
  const row = node.dir === "row";
  // The open tiles share the room a folded one gives up (flex-grow under 1
  // in total would leave it empty).
  const open =
    sizes.reduce(
      (sum, size, i) => sum + (folded(node.children[i]) ? 0 : size),
      0,
    ) || 1;
  const startResize = (i: number, e: React.PointerEvent<HTMLDivElement>) => {
    const a = cells.current[i];
    const b = cells.current[i + 1];
    if (!a || !b || e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const axis = (el: HTMLElement) =>
      row
        ? el.getBoundingClientRect().width
        : el.getBoundingClientRect().height;
    const coord = (ev: PointerEvent | React.PointerEvent) =>
      row ? ev.clientX : ev.clientY;
    const [startA, startB, start] = [axis(a), axis(b), coord(e)];
    let next = node.sizes;
    handle.setPointerCapture?.(e.pointerId);
    handle.classList.add("active");
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      next = resizePair(node.sizes, i, startA, startB, coord(ev) - start);
      setLive(next);
    };
    const stop = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      handle.classList.remove("active");
      setLive(null);
      if (ev.type === "pointerup" && next !== node.sizes)
        resizeSplit(node, next);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  };
  const keyResize = (i: number, e: React.KeyboardEvent) => {
    const less = row ? "ArrowLeft" : "ArrowUp";
    const more = row ? "ArrowRight" : "ArrowDown";
    if (e.key !== less && e.key !== more) return;
    e.preventDefault();
    const pair = node.sizes[i] + node.sizes[i + 1];
    const step = pair * KEY_STEP * (e.key === more ? 1 : -1);
    const a = Math.min(pair * 0.9, Math.max(pair * 0.1, node.sizes[i] + step));
    const out = [...node.sizes];
    out[i] = a;
    out[i + 1] = pair - a;
    resizeSplit(node, out);
  };
  return (
    <div className={"tile-split " + node.dir}>
      {node.children.map((child, i) => (
        <Fragment key={child.id}>
          {/* A folded tile keeps its strip's size: no divider beside it. */}
          {i > 0 && (folded(child) || folded(node.children[i - 1])) && (
            <div className="tile-gap" aria-hidden="true" />
          )}
          {i > 0 && !folded(child) && !folded(node.children[i - 1]) && (
            <div
              className="tile-gutter"
              role="separator"
              aria-orientation={row ? "vertical" : "horizontal"}
              aria-label="Resize tiles"
              aria-valuenow={Math.round(
                (sizes[i - 1] / (sizes[i - 1] + sizes[i])) * 100,
              )}
              aria-valuemin={10}
              aria-valuemax={90}
              tabIndex={0}
              title="Drag to resize"
              onPointerDown={(e) => startResize(i - 1, e)}
              onKeyDown={(e) => keyResize(i - 1, e)}
            />
          )}
          <div
            className={"tile-cell" + (folded(child) ? " folded" : "")}
            ref={(el) => {
              cells.current[i] = el;
            }}
            style={folded(child) ? undefined : { flexGrow: sizes[i] / open }}
          >
            <Node node={child} first={first && i === 0} upright={row} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function Tile({
  node,
  first,
  upright,
}: {
  node: PaneNode;
  first?: boolean;
  upright?: boolean;
}) {
  const env = useContext(EnvContext);
  const { layout, focus } = useTiles();
  const many = !env.compact && panes(layout).length > 1;
  const focused = node.id === focus;
  const max = node.zoom === "max";
  // A folded tile is its strip alone: no body, so its page is hidden like a
  // tab behind another, and its room goes to the tiles beside it.
  const min = !env.compact && node.zoom === "min";
  const Unfold = upright ? UnfoldHorizontal : UnfoldVertical;
  return (
    <section
      className={
        "tile" + (min ? " folded" : "") + (min && upright ? " upright" : "")
      }
      data-tile={node.id}
      data-folded={min || undefined}
      data-focused={(many && focused && !min) || undefined}
      aria-label={describe(node.active, env.pages).title}
      onPointerDownCapture={() => focusTile(node.id)}
      onFocusCapture={() => focusTile(node.id)}
    >
      <div
        className="tile-head"
        onClick={(e) => {
          // The empty part of a folded strip opens the tile.
          if (min && e.target === e.currentTarget) setFolded(node.id, false);
        }}
      >
        {first && env.menu}
        {min && (
          <button
            type="button"
            className="icon-button tile-restore"
            aria-label="Unfold tile"
            title="Unfold tile"
            onClick={() => setFolded(node.id, false)}
          >
            <Unfold size={16} />
          </button>
        )}
        <TabRow node={node} />
        {max && (
          <button
            type="button"
            className="icon-button tile-restore"
            aria-label="Restore tile"
            title="Restore tile (Esc)"
            onClick={() => setMaximized(node.id, false)}
          >
            <Minimize2 size={16} />
          </button>
        )}
        <TileMenu node={node} many={many} />
      </div>
      {!min && (
        <div
          className="tile-body"
          role="tabpanel"
          id={`panel-${node.id}`}
          aria-labelledby={tabId(node.active)}
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key === "Escape" && max) setMaximized(node.id, false);
          }}
        >
          <TileContent key={node.active} view={node.active} tile={node.id} />
        </div>
      )}
    </section>
  );
}

function TileContent({ view, tile }: { view: ViewId; tile: string }) {
  const env = useContext(EnvContext);
  if (isPlace(view))
    return (
      <div className="tile-scroll">
        <div className="place" data-place={view}>
          {env.renderPlace(view)}
        </div>
        {env.footer}
      </div>
    );
  if (isNewView(view))
    return (
      <div className="tile-scroll">
        <NewTabPage view={view} />
      </div>
    );
  const label = pageLabel(view);
  const page = label ? env.pages.get(label) : undefined;
  if (page?.kind === "tab") return <PageTile view={page} tile={tile} />;
  return (
    <div className="browser-placeholder tile-note">
      <span className="placeholder-icon" aria-hidden="true">
        {page ? <AppWindow size={22} /> : <span className="browser-spinner" />}
      </span>
      <strong>{page ? tabTitle(page) : "Opening the page…"}</strong>
      {page && (
        <>
          <span className="small muted">
            This page opened in its own window.
          </span>
          <button
            type="button"
            className="button secondary"
            onClick={() => selectTab(view, env.pages, env.onError)}
          >
            Bring the window forward
          </button>
        </>
      )}
    </div>
  );
}

function TabRow({ node }: { node: PaneNode }) {
  const env = useContext(EnvContext);
  const list = useRef<HTMLDivElement>(null);
  // Arrow keys move between tabs (one tab stop for the row).
  const onKey = (e: React.KeyboardEvent, view: ViewId) => {
    const buttons = [
      ...(list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ??
        []),
    ];
    const i = buttons.indexOf(e.currentTarget as HTMLButtonElement);
    const to =
      e.key === "ArrowRight"
        ? buttons[(i + 1) % buttons.length]
        : e.key === "ArrowLeft"
          ? buttons[(i - 1 + buttons.length) % buttons.length]
          : e.key === "Home"
            ? buttons[0]
            : e.key === "End"
              ? buttons.at(-1)
              : undefined;
    if (to) {
      e.preventDefault();
      to.focus();
      to.click();
    } else if (e.key === "Delete") {
      e.preventDefault();
      closeTab(view, env.onError);
    }
  };
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [node.active]);
  return (
    <div
      className="tile-tabs"
      role="tablist"
      aria-label="Tabs"
      ref={list}
      onDoubleClick={(e) => {
        // The empty room after the last tab, as in a browser.
        if (e.target === e.currentTarget) openNewTab(node.id);
      }}
    >
      {node.tabs.map((view) => {
        const selected = view === node.active;
        const { title, icon, popup, silent } = describe(view, env.pages);
        return (
          <div
            className="tile-tab"
            key={view}
            data-view={view}
            data-active={selected || undefined}
            data-popup={popup || undefined}
          >
            <button
              type="button"
              role="tab"
              id={tabId(view)}
              aria-selected={selected}
              aria-controls={`panel-${node.id}`}
              aria-keyshortcuts="Delete"
              tabIndex={selected ? 0 : -1}
              title={
                popup
                  ? `${title} (pop-up window — select to bring it forward)`
                  : title
              }
              onClick={() => selectTab(view, env.pages, env.onError)}
              onKeyDown={(e) => onKey(e, view)}
              onPointerDown={(e) => env.startDrag(e, view)}
              onAuxClick={(e) => {
                if (e.button === 1) closeTab(view, env.onError);
              }}
            >
              {icon}
              <span className="tile-tab-title">{title}</span>
              {silent && (
                <VolumeX
                  className="tile-tab-silent"
                  size={14}
                  role="img"
                  aria-label="Muted"
                />
              )}
            </button>
            <button
              type="button"
              className="tile-tab-close"
              tabIndex={-1}
              aria-label={`Close ${title}`}
              title="Close tab"
              onClick={() => closeTab(view, env.onError)}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="icon-button tile-new"
        aria-label="New tab"
        title="New tab (Ctrl+T)"
        onClick={() => openNewTab(node.id)}
      >
        <Plus size={18} />
      </button>
    </div>
  );
}

/** The tile's menu: new tabs and tiles, moving the tab, maximizing, closing. */
function TileMenu({ node, many }: { node: PaneNode; many: boolean }) {
  const env = useContext(EnvContext);
  const { layout } = useTiles();
  const min = !env.compact && node.zoom === "min";
  const row = parentDir(layout, node.id) === "row";
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const maxed = node.zoom === "max";
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (e: PointerEvent) => {
      if (
        !menu.current?.contains(e.target as Node) &&
        !button.current?.contains(e.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const act = (fn: () => void) => () => {
    close(false);
    fn();
  };
  const pagesHere = node.tabs.filter((v) => pageLabel(v) !== null).length;
  const items: { label: string; icon: ReactNode; run: () => void }[] = [
    {
      label: "New tab",
      icon: <Plus size={16} />,
      run: () => openNewTab(node.id),
    },
    // One tile is shown under 801px, so there is nothing to split there.
    ...(env.compact
      ? []
      : [
          {
            label: "New tile on the right",
            icon: <Columns2 size={16} />,
            run: () => openNewTab(node.id, "right"),
          },
          {
            label: "New tile below",
            icon: <Rows2 size={16} />,
            run: () => openNewTab(node.id, "bottom"),
          },
          ...(node.tabs.length > 1
            ? [
                {
                  label: "Move this tab to a new tile",
                  icon: <SquareArrowRight size={16} />,
                  run: () => moveTab(node.active, node.id, "right"),
                },
              ]
            : []),
        ]),
    ...(many || maxed
      ? [
          {
            label: maxed ? "Restore tile" : "Maximize tile",
            icon: maxed ? <Minimize2 size={16} /> : <Maximize2 size={16} />,
            run: () => setMaximized(node.id, !maxed),
          },
          ...(min || (!maxed && canFold(layout, node.id))
            ? [
                {
                  label: min ? "Unfold tile" : "Fold tile",
                  icon: row ? (
                    min ? (
                      <UnfoldHorizontal size={16} />
                    ) : (
                      <FoldHorizontal size={16} />
                    )
                  ) : min ? (
                    <UnfoldVertical size={16} />
                  ) : (
                    <FoldVertical size={16} />
                  ),
                  run: () => setFolded(node.id, !min),
                },
              ]
            : []),
          {
            label:
              pagesHere === 0
                ? "Close tile"
                : pagesHere === 1
                  ? "Close tile and its page"
                  : `Close tile and its ${pagesHere} pages`,
            icon: <X size={16} />,
            run: () => {
              node.tabs.forEach((v) => {
                const label = pageLabel(v);
                if (label) void browserAction(label, "close").catch(() => {});
              });
              closeTile(node.id);
              refreshBrowser();
            },
          },
        ]
      : []),
  ];
  return (
    <div className="tile-menu">
      <button
        type="button"
        ref={button}
        className="icon-button"
        aria-label="Tile menu"
        title="Tile menu"
        aria-haspopup="menu"
        aria-expanded={open}
        // Native on the desktop, so the tile's page stays visible under it.
        onClick={() =>
          isDesktop()
            ? void popupMenu(button.current!, items).catch(() => {})
            : setOpen(!open)
        }
      >
        <Ellipsis size={18} />
      </button>
      {open && (
        <div
          className="menu-popover"
          role="menu"
          ref={menu}
          aria-label="Tile"
          onKeyDown={(e) => {
            const buttons = [
              ...(menu.current?.querySelectorAll<HTMLButtonElement>("button") ??
                []),
            ];
            const i = buttons.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            if (e.key === "Escape") {
              e.stopPropagation();
              close();
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              buttons[(i + step + buttons.length) % buttons.length]?.focus();
            } else if (e.key === "Tab") close(false);
          }}
        >
          {items.map((item) => (
            <button
              type="button"
              role="menuitem"
              key={item.label}
              onClick={act(item.run)}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Browser shortcuts. The workspace sees keys while it has focus; a focused
 * page's keys come from the desktop app with the page's label, and act in
 * that page's tile. Cycling from a page goes to the next page, so typing
 * continues there.
 */
function useBrowserShortcuts(
  browser: BrowserState,
  onError: (message: string) => void,
) {
  const perform = (name: BrowserShortcut, label: string | null) => {
    const { layout, focus } = tileState();
    const pages = new Map(browser.tabs.map((t) => [t.label, t]));
    const tile =
      (label ? paneOfView(layout, pageView(label)) : undefined) ??
      paneById(layout, focus);
    if (!tile) return;
    const shown = pageLabel(tile.active);
    if (name === "new-tab") openNewTab(tile.id);
    else if (name === "close-tab") closeTab(tile.active, onError);
    else if (name === "next-tab" || name === "previous-tab") {
      const fromPage = label !== null;
      const list = tile.tabs.filter((v) => {
        const page = pageLabel(v);
        if (page === null) return !fromPage;
        return pages.get(page)?.kind === "tab";
      });
      const next = cycle(list, tile.active, name === "next-tab" ? 1 : -1);
      if (next)
        selectTab(next, pages, onError, fromPage ? "focus" : "activate");
    } else if (shown && pages.get(shown)?.kind === "tab") {
      // Never reload the workspace itself.
      void browserAction(shown, name)
        .catch((e) => onError(describeBrowserError(String(e))))
        .finally(refreshBrowser);
    }
  };
  const latest = useRef(perform);
  latest.current = perform;
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const name = shortcutFor(e, /^Mac/.test(navigator.platform));
      if (!name) return;
      e.preventDefault();
      latest.current(name, null);
    };
    document.addEventListener("keydown", keys);
    const stop = onBrowserShortcut((name, label) =>
      latest.current(name, label),
    );
    return () => {
      document.removeEventListener("keydown", keys);
      stop();
    };
  }, []);
}

interface Drop {
  tile: string;
  zone: Zone;
  index?: number;
  /** The preview, relative to the workspace area. */
  rect: { left: number; top: number; width: number; height: number };
}

/** The share of a tile's body along each edge that splits it. */
const EDGE = 0.25;
const SLOP_PX = 6;

/** Where a tab dropped at (x, y) would go. */
function dropAt(area: HTMLElement, x: number, y: number): Drop | null {
  const base = area.getBoundingClientRect();
  const rel = (
    r: DOMRect | { left: number; top: number; width: number; height: number },
  ) => ({
    left: r.left - base.left,
    top: r.top - base.top,
    width: r.width,
    height: r.height,
  });
  for (const tile of area.querySelectorAll<HTMLElement>("[data-tile]")) {
    const r = tile.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const id = tile.dataset.tile!;
    // A folded tile takes the tab and opens.
    if (tile.dataset.folded) return { tile: id, zone: "center", rect: rel(r) };
    const head = tile.querySelector(".tile-head")!.getBoundingClientRect();
    if (y <= head.bottom) {
      const tabs = [...tile.querySelectorAll<HTMLElement>(".tile-tab")].map(
        (t) => t.getBoundingClientRect(),
      );
      const index = tabs.filter((t) => t.left + t.width / 2 < x).length;
      const edge =
        index < tabs.length
          ? tabs[index].left
          : (tabs.at(-1)?.right ?? head.left);
      return {
        tile: id,
        zone: "center",
        index,
        rect: rel({
          left: edge - 1.5,
          top: head.top + 6,
          width: 3,
          height: head.height - 12,
        }),
      };
    }
    const body = tile.querySelector(".tile-body")!.getBoundingClientRect();
    const fx = (x - body.left) / body.width;
    const fy = (y - body.top) / body.height;
    const near = Math.min(fx, 1 - fx, fy, 1 - fy);
    const zone: Zone =
      near >= EDGE
        ? "center"
        : near === fx
          ? "left"
          : near === 1 - fx
            ? "right"
            : near === fy
              ? "top"
              : "bottom";
    const half = { ...rel(body) };
    if (zone === "left" || zone === "right") half.width /= 2;
    if (zone === "top" || zone === "bottom") half.height /= 2;
    if (zone === "right") half.left += half.width;
    if (zone === "bottom") half.top += half.height;
    return { tile: id, zone, rect: half };
  }
  return null;
}

/**
 * Drag a tab with a mouse or pen: onto another tile's tabs (at the place the
 * bar shows), into a tile, or to a tile's edge to split it. Escape cancels.
 * University pages hide during the drag so every tile can show the preview.
 */
function useTabDrag(area: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [state, setState] = useState<{
    view: ViewId;
    drop: Drop | null;
  } | null>(null);
  useCoversBrowser(!!state);
  const start = (e: React.PointerEvent, view: ViewId) => {
    if (
      !enabled ||
      e.button !== 0 ||
      e.pointerType === "touch" ||
      !area.current
    )
      return;
    const [x0, y0] = [e.clientX, e.clientY];
    let started = false;
    let drop: Drop | null = null;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId || !area.current) return;
      if (!started) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < SLOP_PX) return;
        started = true;
      }
      drop = dropAt(area.current, ev.clientX, ev.clientY);
      setState({ view, drop });
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      if (!started) return;
      setState(null);
      // The click that ends a drag does not also select.
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (commit && drop) moveTab(view, drop.tile, drop.zone, drop.index);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId === e.pointerId) finish(true);
    };
    const cancel = () => finish(false);
    const escape = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
  };
  return { state, start };
}

/** The direction of the split holding a tile, if any. */
function parentDir(root: LayoutNode, id: string): "row" | "col" | undefined {
  if (root.type === "pane") return undefined;
  for (const child of root.children) {
    if (child.type === "pane" && child.id === id) return root.dir;
    const found = parentDir(child, id);
    if (found) return found;
  }
  return undefined;
}
