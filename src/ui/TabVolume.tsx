import { useEffect, useRef, useState } from "react";
import { Volume1, Volume2, VolumeX } from "lucide-react";
import { updateSettings } from "../core/db";
import {
  browserVolume,
  isDesktop,
  type UniversityBrowserView,
} from "../core/desktop-browser";
import { describeBrowserError } from "../core/browser-notice";
import { refreshBrowser } from "./browser-state";
import { useApp } from "./context";

type Volume = { level: number; muted: boolean };
const heard = (v: Volume) => (v.muted ? 0 : v.level);
const volumeOf = (view: UniversityBrowserView): Volume => ({
  level: view.volume ?? 1,
  muted: view.muted ?? false,
});
/** What the tab's sounds are scaled by, 0–1. */
export const tabHeard = (view: UniversityBrowserView) => heard(volumeOf(view));

/** A drag is over: its last level is the one to keep. */
const SETTLED_MS = 400;

/**
 * The slider follows the hand. One request at a time goes to the desktop app,
 * and the last value wins; `keep` runs once the hand has rested.
 */
function useVolume<T>(
  saved: T,
  same: (a: T, b: T) => boolean,
  send: (next: T) => Promise<unknown>,
  keep: (next: T) => void,
) {
  const [draft, setDraft] = useState<T | null>(null);
  const wanted = useRef<T | null>(null);
  const sending = useRef(false);
  const kept = useRef<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (draft !== null && !sending.current && same(saved, draft))
      setDraft(null);
  });
  // The tab was closed or another one shown in the middle of a drag.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      kept.current?.();
    },
    [],
  );
  /** A mute is not `chosen`: the level chosen just before is still kept. */
  const change = (next: T, chosen = true) => {
    setDraft(next);
    wanted.current = next;
    if (chosen) {
      kept.current = () => {
        kept.current = null;
        keep(next);
      };
      clearTimeout(timer.current);
      timer.current = setTimeout(() => kept.current?.(), SETTLED_MS);
    }
    if (sending.current) return;
    sending.current = true;
    void (async () => {
      try {
        while (wanted.current !== null) {
          const now = wanted.current;
          wanted.current = null;
          await send(now);
        }
      } catch {
        // `send` has said why; show what the tab really has.
        wanted.current = null;
        setDraft(null);
      }
      sending.current = false;
      refreshBrowser();
    })();
  };
  return [draft ?? saved, change] as const;
}

function Slider({
  percent,
  label,
  onChange,
}: {
  percent: number;
  label: string;
  onChange: (level: number) => void;
}) {
  return (
    <input
      type="range"
      min={0}
      max={100}
      step={5}
      value={percent}
      aria-label={label}
      aria-valuetext={`${percent}%`}
      title={`${label} ${percent}%`}
      onChange={(e) => onChange(Number(e.target.value) / 100)}
    />
  );
}

/** Above each page: the volume of everything that tab plays. */
export function TabVolume({
  view,
  onError,
}: {
  view: UniversityBrowserView;
  onError: (message: string) => void;
}) {
  const { settings, run } = useApp();
  const [value, change] = useVolume<Volume>(
    volumeOf(view),
    (a, b) => a.muted === b.muted && Math.abs(a.level - b.level) < 0.001,
    (next) =>
      browserVolume(view.label, next.level, next.muted).catch((e) => {
        onError(describeBrowserError(String(e)));
        throw e;
      }),
    // New tabs start at the level last chosen, never silent.
    (next) => {
      if (heard(next) > 0 && next.level !== settings.tabVolume)
        void run(() => updateSettings({ tabVolume: next.level }));
    },
  );
  const percent = Math.round(heard(value) * 100);
  const Icon = percent === 0 ? VolumeX : percent < 50 ? Volume1 : Volume2;
  const action = percent === 0 ? "Unmute tab" : "Mute tab";
  return (
    <div className="tab-volume" role="group" aria-label="Tab volume">
      <button
        type="button"
        className="icon-button"
        aria-label={action}
        title={`${action} (volume ${percent}%)`}
        onClick={() =>
          change(
            percent === 0
              ? {
                  level: value.level || settings.tabVolume || 0.5,
                  muted: false,
                }
              : { level: value.level, muted: true },
            false,
          )
        }
      >
        <Icon size={18} aria-hidden="true" />
      </button>
      <Slider
        percent={percent}
        label="Tab volume"
        onChange={(level) => change({ level, muted: false })}
      />
    </div>
  );
}

/** In Settings: every open tab at once, and where new tabs start. */
export function AllTabsVolume() {
  const { settings, run } = useApp();
  const [level, change] = useVolume<number>(
    settings.tabVolume ?? 1,
    (a, b) => a === b,
    (next) => browserVolume("all", next),
    (next) => void run(() => updateSettings({ tabVolume: next })),
  );
  const percent = Math.round(level * 100);
  return (
    <div className="tab-volume">
      <Volume2 size={18} aria-hidden="true" />
      <Slider percent={percent} label="Tab volume" onChange={change} />
      <output className="tab-volume-value">{percent}%</output>
    </div>
  );
}

/** Tells the desktop app the saved level, at start and after each change. */
export function useStartVolume(saved: number | undefined) {
  useEffect(() => {
    if (isDesktop() && saved !== undefined)
      void browserVolume("start", saved).catch(() => {});
  }, [saved]);
}
