import { useState, useRef } from "react";
import { Download, Upload, ShieldCheck, Trash2 } from "lucide-react";
import { useApp } from "../ui/context";
import { PageTitle, Field, Dialog, useDialogAction } from "../ui/shared";
import { Connections } from "../ui/Connections";
import { SpeechSetup } from "../ui/AiSetup";
import { AiRoutes, ROUTE_TARGETS } from "../ui/AiRoutes";
import { MeaningSettings } from "../ui/MeaningSearch";
import { LayoutSettings } from "../ui/LayoutSettings";
import { VideoVolume } from "../ui/VideoVolume";
import { isDesktop } from "../core/desktop-browser";
import { updateSettings, resetWorkspaceData } from "../core/db";
import { forgetAi } from "../ai/forget";
import { exportWorkspace, importWorkspace } from "../core/portable";
export function Settings() {
  const { settings, run, notify } = useApp();
  const { run: erase, error, clearError } = useDialogAction();
  const [working, setWorking] = useState(false),
    [resetting, setResetting] = useState(false),
    [phrase, setPhrase] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const ai = (
    <section className="panel settings-section" aria-labelledby="set-ai">
      <h2 id="set-ai">AI and transcription</h2>
      <AiRoutes />
      <div id={ROUTE_TARGETS.ai}>
        <Connections />
      </div>
      <div id={ROUTE_TARGETS.speech}>
        <SpeechSetup />
      </div>
      <MeaningSettings />
    </section>
  );
  return (
    <>
      <PageTitle
        title="Settings"
        description="AI and transcription, appearance, tiles and the data on this device."
      />
      <div className="settings-stack">
        {ai}
        <section className="panel settings-section" aria-labelledby="set-look">
          <h2 id="set-look">Appearance</h2>
          <div className="segmented" role="radiogroup" aria-label="Theme">
            {(
              [
                ["system", "Match system"],
                ["light", "Light"],
                ["dark", "Dark"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                role="radio"
                aria-checked={settings.theme === value}
                className={settings.theme === value ? "selected" : ""}
                onClick={() => void run(() => updateSettings({ theme: value }))}
              >
                {label}
              </button>
            ))}
          </div>
        </section>
        {isDesktop() && (
          <section
            className="panel settings-section"
            aria-labelledby="set-volume"
          >
            <h2 id="set-volume">Video volume</h2>
            <p className="muted">
              Applies to every ZEN Study video and is kept when Zenrich
              restarts. The same slider is above each Study page.
            </p>
            <VideoVolume showValue />
            <p className="small muted settings-hint">
              The volume control in Study&rsquo;s own player changes only the
              video that is open.
            </p>
          </section>
        )}
        <LayoutSettings />
        {settings.modules.includes("review") && <ReviewSettings />}
        <section
          className="panel settings-section data-section"
          aria-labelledby="set-data"
        >
          <h2 id="set-data">Your data on this device</h2>
          <p className="muted">
            Notes, tasks, review cards, imported audio and course text. Original
            course files, AI keys and search indexes are not included in
            backups. Backups are not encrypted. To read your courses without
            Zenrich, use Archive → Export courses.
          </p>
          <div className="button-row">
            <button
              className="button primary"
              disabled={working}
              onClick={async () => {
                setWorking(true);
                await run(async () => {
                  if (await exportWorkspace())
                    notify("Backup saved. Keep a copy somewhere safe.");
                });
                setWorking(false);
              }}
            >
              <Download size={17} />
              Export workspace
            </button>
            <button
              className="button secondary"
              disabled={working}
              onClick={() => input.current?.click()}
            >
              <Upload size={17} />
              Import backup or capture
            </button>
          </div>
          <input
            ref={input}
            type="file"
            hidden
            accept=".zenrich,.zip,.json"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) {
                setWorking(true);
                await run(async () => {
                  const message = await importWorkspace(f);
                  if (message) notify(message);
                });
                setWorking(false);
              }
              e.target.value = "";
            }}
          />
          <p className="footnote">
            Importing adds copies without overwriting existing work. Study
            deadlines already here are kept instead of duplicated.
          </p>
          <div className="danger-zone">
            <div>
              <h3>Erase everything on this device</h3>
              <p className="muted small">
                Deletes notes, tasks, cards, audio, course text and Study
                positions. Your AI connection and saved key are kept. Export a
                backup first.
              </p>
            </div>
            <button
              className="button secondary danger"
              disabled={working}
              onClick={() => {
                setPhrase("");
                clearError();
                setResetting(true);
              }}
            >
              <Trash2 size={16} />
              Erase data…
            </button>
          </div>
        </section>
        <section className="privacy-note">
          <ShieldCheck size={22} />
          <p>
            <strong>Private by default.</strong> No Zenrich account, analytics
            or hosted backend. AI requests go only to the endpoint you choose.
            Each browser or app keeps its own workspace; use export and import
            to move between them.
          </p>
        </section>
      </div>
      {resetting && (
        <Dialog
          title="Erase all data on this device?"
          error={error}
          onClose={() => setResetting(false)}
        >
          <p>
            This cannot be undone. Type <strong>erase</strong> to confirm.
          </p>
          <Field label="Confirmation">
            <input
              value={phrase}
              autoFocus
              autoComplete="off"
              onChange={(e) => setPhrase(e.target.value)}
            />
          </Field>
          <div className="dialog-actions">
            <button
              className="button secondary"
              onClick={() => setResetting(false)}
            >
              Cancel
            </button>
            <button
              className="button danger-solid"
              disabled={working || phrase.trim().toLowerCase() !== "erase"}
              onClick={() =>
                void erase(async () => {
                  setWorking(true);
                  try {
                    await resetWorkspaceData();
                    forgetAi();
                    setResetting(false);
                  } finally {
                    setWorking(false);
                  }
                }, "All data on this device was erased.")
              }
            >
              Erase everything
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

const targets = [0.8, 0.85, 0.9, 0.95] as const;
/** The share of cards the schedule aims to keep in memory (FSRS retention). */
function ReviewSettings() {
  const { settings, run } = useApp();
  const value = settings.review?.retention ?? 0.9;
  return (
    <section className="panel settings-section" aria-labelledby="set-review">
      <h2 id="set-review">Review</h2>
      <p className="muted" id="set-review-hint">
        How much of what you study should you still remember when a card comes
        back? Higher means more reviews each day.
      </p>
      <div
        className="segmented"
        role="radiogroup"
        aria-label="Remembering target"
        aria-describedby="set-review-hint"
      >
        {targets.map((t) => (
          <button
            key={t}
            role="radio"
            aria-checked={Math.abs(value - t) < 0.001}
            className={Math.abs(value - t) < 0.001 ? "selected" : ""}
            onClick={() =>
              void run(() =>
                updateSettings({
                  review: { ...settings.review, retention: t },
                }),
              )
            }
          >
            {Math.round(t * 100)}%{t === 0.9 ? " (default)" : ""}
          </button>
        ))}
      </div>
    </section>
  );
}
