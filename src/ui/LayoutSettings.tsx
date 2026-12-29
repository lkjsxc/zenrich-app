import type { Preset, ViewId } from "../core/tiles";
import { useApp } from "./context";
import { corePlaces } from "./places";
import {
  applyPreset,
  setOpenWhere,
  useTiles,
  type OpenWhere,
} from "./tiles-state";

/** A small picture of each arrangement: page tiles shaded, tool tiles plain. */
function Diagram({ preset }: { preset: Preset }) {
  const page = "layout-diagram-page";
  return (
    <svg
      className="layout-diagram"
      viewBox="0 0 64 40"
      width="64"
      height="40"
      aria-hidden="true"
    >
      {preset === "single" && (
        <rect className={page} x="1" y="1" width="62" height="38" rx="3" />
      )}
      {preset === "side" && (
        <>
          <rect className={page} x="1" y="1" width="37" height="38" rx="3" />
          <rect x="41" y="1" width="22" height="38" rx="3" />
        </>
      )}
      {preset === "study" && (
        <>
          <rect className={page} x="1" y="1" width="37" height="38" rx="3" />
          <rect x="41" y="1" width="22" height="22" rx="3" />
          <rect x="41" y="26" width="22" height="13" rx="3" />
        </>
      )}
    </svg>
  );
}

const presets: { id: Preset; name: string; detail: string }[] = [
  {
    id: "single",
    name: "One tile",
    detail: "Every tab together, as in a browser",
  },
  {
    id: "side",
    name: "Page beside tools",
    detail: "University pages left, Zenrich right",
  },
  {
    id: "study",
    name: "Study day",
    detail: "A page, Library and AI assistant",
  },
];

const openChoices: { id: OpenWhere; name: string; detail: string }[] = [
  {
    id: "kind",
    name: "Pages with pages",
    detail:
      "University pages open in the tile that shows a page, and Zenrich tools in the tile that shows a tool, so your notes stay beside the page.",
  },
  {
    id: "focused",
    name: "In the tile I'm using",
    detail: "Everything opens in the tile you last used.",
  },
];

/** Settings → Tiles and tabs. Stored on this device, like the sidebar width. */
export function LayoutSettings() {
  const { settings, notify } = useApp();
  const { openWhere } = useTiles();
  const available = (view: ViewId) =>
    corePlaces.includes(view as never) || settings.modules.includes(view);
  const chosen = openChoices.find((c) => c.id === openWhere)!;
  return (
    <section className="panel settings-section" aria-labelledby="set-tiles">
      <h2 id="set-tiles">Tiles and tabs</h2>
      <p className="muted">
        Put a university page and your notes side by side. Drag a tab onto
        another tile, or to a tile&rsquo;s edge to split it; drag the line
        between tiles to resize. Each tile&rsquo;s &hellip; menu has the same
        choices.
      </p>
      <h3 className="settings-subhead">Arrange the open tabs</h3>
      <div className="layout-presets">
        {presets.map((p) => (
          <button
            type="button"
            key={p.id}
            className="layout-preset"
            onClick={() => {
              applyPreset(p.id, available);
              notify(`Arranged as “${p.name}”.`);
            }}
          >
            <Diagram preset={p.id} />
            <span>
              <strong>{p.name}</strong>
              <span className="small muted">{p.detail}</span>
            </span>
          </button>
        ))}
      </div>
      <h3 className="settings-subhead" id="set-open-where">
        Where new tabs open
      </h3>
      <div
        className="segmented"
        role="radiogroup"
        aria-labelledby="set-open-where"
      >
        {openChoices.map((c) => (
          <button
            type="button"
            key={c.id}
            role="radio"
            aria-checked={openWhere === c.id}
            className={openWhere === c.id ? "selected" : ""}
            onClick={() => setOpenWhere(c.id)}
          >
            {c.name}
          </button>
        ))}
      </div>
      <p className="small muted settings-hint">{chosen.detail}</p>
      <p className="small muted layout-foot">
        In a window narrower than 801 pixels one tile shows every tab; the
        arrangement comes back when the window is wider.
      </p>
    </section>
  );
}
