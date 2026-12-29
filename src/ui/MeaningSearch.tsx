// Search by meaning: a second, small model reads every page once on this
// computer. The offer under search results, and its place in Settings.
import { useState } from "react";
import { RefreshCw, TextSearch } from "lucide-react";
import { localSupported } from "../ai/local";
import { pause, rebuild, resume, useIndexStatus } from "../search";
import { formatBytes } from "./local-names";
import { Message } from "./shared";

const failures: Record<string, string> = {
  disk: "The download stopped: the disk is full.",
  verification: "The downloaded file was damaged and was removed. Try again.",
  download: "The download stopped. Check your internet connection.",
};
const failure = (code = "") =>
  failures[code] ??
  "Your pages could not be read for search by meaning. Search still finds words.";

function Progress() {
  const s = useIndexStatus();
  const loading = s.at === "downloading";
  const [done, total] = loading
    ? [s.downloaded ?? 0, s.modelBytes]
    : [s.done, s.total];
  const percent = total ? Math.floor((done / total) * 100) : undefined;
  const text = loading
    ? `Downloading: ${formatBytes(done)} of ${formatBytes(total)}`
    : total
      ? `Reading your pages: ${done.toLocaleString()} of ${total.toLocaleString()} passages`
      : "Getting ready to read your pages…";
  return (
    <div className="local-progress">
      <div
        className="meter"
        data-indeterminate={percent === undefined || undefined}
        role="progressbar"
        aria-label="Search by meaning"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span
          style={percent === undefined ? undefined : { width: `${percent}%` }}
        />
      </div>
      <p className="local-progress-line">{text}</p>
    </div>
  );
}

const busy = (at: string) => at === "building" || at === "downloading";

/** Under the results of a search, until it is set up. */
export function MeaningOffer() {
  const s = useIndexStatus();
  const [pressed, setPressed] = useState(false);
  if (!localSupported() || s.at === "ready") return null;
  if (busy(s.at))
    return (
      <div className="search-offer">
        <div className="search-offer-progress">
          <strong className="small">Search by meaning</strong>
          <Progress />
        </div>
        <button
          type="button"
          className="button secondary"
          autoFocus={pressed}
          onClick={pause}
        >
          Stop
        </button>
      </div>
    );
  return (
    <div className="search-offer">
      {s.at === "failed" ? (
        <div className="search-offer-progress">
          <strong className="small">Search by meaning</strong>
          <Message role="alert" text={failure(s.code)} />
        </div>
      ) : (
        <p className="small">
          <strong>Search by meaning</strong> also finds passages that say it in
          other words or in another language. A small extra model reads your
          pages on this computer. The first time, it downloads{" "}
          {formatBytes(s.modelBytes)}.
        </p>
      )}
      <button
        type="button"
        className="button secondary"
        onClick={() => {
          setPressed(true);
          void resume();
        }}
      >
        {s.at === "failed" ? "Try again" : "Turn on search by meaning"}
      </button>
    </div>
  );
}

export function MeaningSettings() {
  const s = useIndexStatus();
  if (!localSupported()) return null;
  const on = s.at !== "off";
  return (
    <section
      className="speech-setup meaning-settings"
      aria-labelledby="set-meaning"
    >
      <div className="speech-setup-head">
        <TextSearch size={18} aria-hidden="true" />
        <h3 id="set-meaning">Search by meaning</h3>
        <span className={"badge " + (s.at === "ready" ? "ok" : "")}>
          {s.at === "ready"
            ? "On"
            : s.at === "failed"
              ? "Stopped"
              : on
                ? "Setting up"
                : "Off"}
        </span>
      </div>
      <p className="muted small">
        Library search and the AI assistant also find passages that say the same
        thing in other words or in another language. A small extra model reads
        your pages on this computer, and new pages as you add them. If the
        assistant uses an online AI service, that service gets the passages it
        looks up.{" "}
        {s.at === "ready"
          ? `It has read ${s.total.toLocaleString()} passages.`
          : `The first time, it downloads ${formatBytes(s.modelBytes)}.`}
      </p>
      {busy(s.at) && <Progress />}
      {s.at === "failed" && <Message role="alert" text={failure(s.code)} />}
      <div className="button-row">
        {!on || s.at === "failed" ? (
          <button
            type="button"
            className="button secondary"
            onClick={() => void resume()}
          >
            {on ? "Try again" : "Turn on"}
          </button>
        ) : (
          <button type="button" className="button secondary" onClick={pause}>
            {busy(s.at) ? "Stop" : "Turn off"}
          </button>
        )}
        {s.at === "ready" && (
          <button
            type="button"
            className="button quiet"
            title="Use this if results look wrong"
            onClick={() => void rebuild()}
          >
            <RefreshCw size={15} aria-hidden="true" />
            Read all pages again
          </button>
        )}
      </div>
    </section>
  );
}
