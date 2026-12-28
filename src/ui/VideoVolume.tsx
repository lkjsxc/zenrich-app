import { useEffect, useRef, useState } from "react";
import { Volume1, Volume2, VolumeX } from "lucide-react";
import { updateSettings } from "../core/db";
import type { Settings } from "../core/schema";
import { heardVolume } from "../core/video-volume";
import { useApp } from "./context";

type Saved = NonNullable<Settings["videoVolume"]>;

/**
 * The volume of ZEN Study's videos: a mute button and a slider. The same
 * control is in the toolbar of a Study page and in Settings; both show and
 * change the one saved value.
 */
export function VideoVolume({ showValue = false }: { showValue?: boolean }) {
  const { settings, run } = useApp();
  // The slider follows the hand; the saved value catches up.
  const [draft, setDraft] = useState<Saved | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const value = draft ?? settings.videoVolume ?? { level: 1 };
  const heard = heardVolume(value)!;
  const percent = Math.round(heard * 100);
  useEffect(() => {
    if (draft && heardVolume(settings.videoVolume) === heardVolume(draft))
      setDraft(null);
  }, [settings.videoVolume, draft]);
  const save = (next: Saved) => {
    setDraft(next);
    queue.current = queue.current.then(async () => {
      if (!(await run(() => updateSettings({ videoVolume: next }))))
        setDraft(null);
    });
  };
  const Icon = percent === 0 ? VolumeX : percent < 50 ? Volume1 : Volume2;
  const action = percent === 0 ? "Unmute videos" : "Mute videos";
  return (
    <div className="video-volume" role="group" aria-label="Video volume">
      <button
        type="button"
        className="icon-button"
        aria-label={action}
        title={`${action} (volume ${percent}%)`}
        onClick={() =>
          save(
            percent === 0
              ? { level: value.level || 0.5 }
              : { level: value.level, muted: true },
          )
        }
      >
        <Icon size={18} aria-hidden="true" />
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={percent}
        aria-label="Video volume"
        aria-valuetext={`${percent}%`}
        title={`Video volume ${percent}%`}
        onChange={(e) => save({ level: Number(e.target.value) / 100 })}
      />
      {showValue && <output className="video-volume-value">{percent}%</output>}
    </div>
  );
}
