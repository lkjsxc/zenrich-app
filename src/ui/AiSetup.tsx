import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AudioLines, Check, Cloud, Cpu, Download, Square } from "lucide-react";
import { localSupported } from "../ai/local";
import {
  cancelLocalAiSetup,
  checkLocalAi,
  localAiReady,
  setupLocalAi,
  useLocalAi,
  type LocalAi,
} from "../ai/useLocalAi";
import { isDesktop } from "../core/desktop-browser";
import { hasNativeArchive } from "../archive/native";
import { desktopTask } from "../archive/desktop-client";
import {
  markSpeechReady,
  onSpeechReady,
  prepareSpeech,
  speechReadyAt,
} from "../archive/audio";
import { DEFAULT_SPEECH } from "../ai/transcription";
import { useApp } from "./context";

/** What the student sees for the local model; its file name is in Advanced. */
export const LOCAL_MODEL_NAME = "NVIDIA Nemotron 3.5 Bolt";
// docs/local-ai.md: the model file plus an 18-29 MB runtime.
const DOWNLOAD = "about 5.1 GB";
const PICTURE_DOWNLOAD = "560 MB";

export function formatBytes(n: number) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}

/** A short state label for badges (Study side card, the choice cards). */
export function localAiBadge(ai: LocalAi) {
  const s = ai.status;
  if (ai.preparing && s?.state === "downloading" && s.total)
    return `Downloading ${Math.floor((s.bytes / s.total) * 100)}%`;
  if (ai.preparing) return "Setting up…";
  if (!s) return ai.error ? "Not available" : "Checking…";
  return s.state === "ready"
    ? "Ready"
    : s.state === "unsupported"
      ? "Not available"
      : "Not set up";
}

function Progress({ ai }: { ai: LocalAi }) {
  const s = ai.status;
  const part =
    s?.asset === "runtime"
      ? "the AI runtime"
      : s?.asset === "vision"
        ? "picture reading"
        : "the AI model";
  const known = !!s?.total && s.state === "downloading";
  const percent = known ? Math.floor((s!.bytes / s!.total) * 100) : 0;
  return (
    <div className="local-progress">
      <div
        className="meter"
        data-indeterminate={!known || undefined}
        role="progressbar"
        aria-label="Local AI setup"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={known ? percent : undefined}
      >
        <span style={known ? { width: `${percent}%` } : undefined} />
      </div>
      <p className="local-progress-line" role="status">
        {s?.state === "verifying"
          ? `Checking ${part}…`
          : known
            ? `Downloading ${part} · ${formatBytes(s!.bytes)} of ${formatBytes(s!.total)} · ${percent}%`
            : "Starting the download…"}
      </p>
    </div>
  );
}

/** The optional part that lets the local model look at quiz pictures. */
function PictureReading({ ready }: { ready: boolean }) {
  return ready ? (
    <p className="local-ready">
      <Check size={17} aria-hidden="true" />
      <span>
        <strong>Looks at pictures in Study quizzes.</strong> It misreads some,
        so these answers are listed under Answers to check.
      </span>
    </p>
  ) : (
    <div className="local-pictures">
      <p className="muted small">
        Optional: let it look at the pictures in Study quizzes. It reads simple
        shapes and most bar charts, but often misreads diagrams and
        seven-segment digits. Without this, Zenrich tries picture choices one
        after another and answers written and checkbox questions without seeing
        the figure.
      </p>
      <div className="button-row">
        <button
          type="button"
          className="button secondary"
          onClick={() => void setupLocalAi(true)}
        >
          <Download size={16} aria-hidden="true" />
          Add picture reading ({PICTURE_DOWNLOAD})
        </button>
      </div>
    </div>
  );
}

/**
 * Status and the one setup action for AI on this computer. Nothing downloads
 * until the student chooses Download; checking only asks the helper.
 */
export function LocalAiPanel({ compact }: { compact?: boolean }) {
  const supported = localSupported();
  const ai = useLocalAi(supported);
  const s = ai.status;
  if (!supported)
    return (
      <p className="muted small">
        Available in the Zenrich desktop app on Windows, macOS with Apple
        silicon and Linux. Here, choose an online service.
      </p>
    );
  if (s?.state === "unsupported")
    return (
      <p className="muted small">
        This computer&rsquo;s system is not supported. Choose an online service
        instead.
      </p>
    );
  const ready = localAiReady(ai);
  return (
    <div className="local-ai" data-compact={compact || undefined}>
      {ready && !ai.preparing ? (
        <>
          <p className="local-ready">
            <Check size={17} aria-hidden="true" />
            <span>
              <strong>Ready on this computer.</strong> {LOCAL_MODEL_NAME}{" "}
              answers without an account or key, also offline.
            </span>
          </p>
          {!compact && <PictureReading ready={!!s?.vision} />}
        </>
      ) : ai.preparing ? (
        <>
          <Progress ai={ai} />
          <div className="button-row">
            <button
              type="button"
              className="button secondary"
              onClick={cancelLocalAiSetup}
            >
              <Square size={14} />
              Cancel download
            </button>
            <span className="muted small">
              You can keep using Zenrich while it downloads.
            </span>
          </div>
        </>
      ) : !s && !ai.error ? (
        <p className="muted small" role="status">
          Checking this computer…
        </p>
      ) : (
        <>
          {!compact && (
            <p className="local-lede">
              One download of {DOWNLOAD}. Then {LOCAL_MODEL_NAME} answers on
              this computer: free, no account or key, and your materials stay
              here.
            </p>
          )}
          {compact && (
            <p className="local-lede">
              <strong>Set up AI on this computer to ask.</strong> One download
              of {DOWNLOAD}; free, no account or key.
            </p>
          )}
          <div className="button-row">
            <button
              type="button"
              className="button primary"
              disabled={!s}
              onClick={() => void setupLocalAi()}
            >
              <Download size={16} />
              {ai.error ? "Try again" : "Download (5.1 GB)"}
            </button>
            {!s && (
              <button
                type="button"
                className="button secondary"
                onClick={() => void checkLocalAi()}
              >
                Check again
              </button>
            )}
          </div>
          {!compact && (
            <p className="footnote">
              Needs about 5.5 GB of free disk space, and about 6 GB of free
              memory while it answers. Answers take longer than online services,
              especially without a graphics card. The model (NVIDIA, OpenMDW
              license) comes from Hugging Face and the llama.cpp runtime from
              GitHub; both are checked before use and saved in .zenrich/local-ai
              in your home folder.
            </p>
          )}
        </>
      )}
      {ai.error && !ai.preparing && (
        <p className="inline-error" role="alert">
          {ai.error}
        </p>
      )}
    </div>
  );
}

/** The two places AI can run, as one radio group of cards. */
export function AiChoice({
  local,
  onChange,
  disabled,
}: {
  local: boolean;
  onChange: (local: boolean) => void;
  disabled?: boolean;
}) {
  const supported = localSupported();
  const ai = useLocalAi(supported);
  const options = [
    {
      value: true,
      icon: Cpu,
      title: "This computer",
      tag: supported ? "Recommended" : "Desktop app",
      text: "Free and private. No account or key; works offline after one download.",
      off: !supported,
    },
    {
      value: false,
      icon: Cloud,
      title: "Online service",
      tag: "",
      text: "Faster answers on any device. Needs an API key from a provider such as OpenRouter.",
      off: false,
    },
  ];
  return (
    <div className="ai-choice" role="radiogroup" aria-label="Where AI runs">
      {options.map(({ value, icon: Icon, title, tag, text, off }) => (
        <label
          key={title}
          className="ai-choice-card"
          data-selected={local === value || undefined}
          data-disabled={off || disabled || undefined}
        >
          <input
            type="radio"
            name="ai-runs"
            checked={local === value}
            disabled={off || disabled}
            onChange={() => onChange(value)}
          />
          <span className="ai-choice-head">
            <Icon size={18} aria-hidden="true" />
            <strong>{title}</strong>
            {value && supported && local ? (
              <span
                className={"badge " + (localAiReady(ai) ? "ok" : "")}
                aria-live="polite"
              >
                {localAiBadge(ai)}
              </span>
            ) : (
              tag && <span className="badge">{tag}</span>
            )}
          </span>
          <span className="ai-choice-text">{text}</span>
        </label>
      ))}
    </div>
  );
}

/** When the local speech models last checked out (a hint). */
export const useSpeechReadyAt = () =>
  useSyncExternalStore(onSpeechReady, speechReadyAt);

/**
 * Lecture transcription runs through the bundled helper (the desktop app, or
 * Edge with the helper). Its models download on first use; this lets the
 * student do that ahead of time instead of in the middle of a lecture.
 */
export function SpeechSetup() {
  const { settings, go } = useApp();
  const [busy, setBusy] = useState(false),
    [stage, setStage] = useState(""),
    [error, setError] = useState(""),
    readyAt = useSpeechReadyAt();
  const control = useRef<AbortController | null>(null);
  useEffect(() => () => control.current?.abort(), []);
  const native = isDesktop() || hasNativeArchive();
  const config = settings.speech ?? DEFAULT_SPEECH;
  let host = "";
  try {
    host = new URL(config.baseUrl).hostname;
  } catch {}
  const local = ["localhost", "127.0.0.1"].includes(host);
  async function prepare() {
    const c = new AbortController();
    control.current = c;
    setBusy(true);
    setError("");
    setStage("Starting…");
    try {
      if (isDesktop()) {
        await desktopTask({ kind: "prepareSpeech" }, c.signal, setStage);
        markSpeechReady();
      } else await prepareSpeech(c.signal, setStage);
    } catch (e) {
      setError(
        c.signal.aborted
          ? "Stopped. Finished files are kept."
          : e instanceof Error
            ? e.message
            : "Setup failed. Try again.",
      );
    } finally {
      control.current = null;
      setBusy(false);
      setStage("");
    }
  }
  return (
    <div className="speech-setup">
      <div className="speech-setup-head">
        <AudioLines size={18} aria-hidden="true" />
        <h3>Lecture transcription</h3>
        {native && local && (
          <span className={"badge " + (readyAt ? "ok" : "")}>
            {busy ? "Setting up…" : readyAt ? "Ready" : "Not set up"}
          </span>
        )}
      </div>
      {!native ? (
        <p className="muted small">
          Recordings are transcribed by an online speech service you set up
          under{" "}
          <button
            type="button"
            className="text-link"
            onClick={() => go("lectures")}
          >
            Transcripts
          </button>
          . The desktop app transcribes on this computer instead, with no key.
        </p>
      ) : !local ? (
        <p className="muted small">
          Uses the speech service at {host || "your endpoint"}. To transcribe on
          this computer again, choose Use local Qwen3-ASR under{" "}
          <button
            type="button"
            className="text-link"
            onClick={() => go("lectures")}
          >
            Transcripts
          </button>
          .
        </p>
      ) : (
        <>
          <p className="muted small">
            Qwen3-ASR turns recordings into text on this computer, with no
            account or key. It needs one download of about 940 MB, done
            automatically on the first transcript, or now.
          </p>
          {busy && (
            <p className="local-progress-line" role="status">
              {stage}
            </p>
          )}
          <div className="button-row">
            {busy ? (
              <button
                type="button"
                className="button secondary"
                onClick={() => control.current?.abort()}
              >
                <Square size={14} />
                Cancel
              </button>
            ) : (
              <button
                type="button"
                className={"button " + (readyAt ? "secondary" : "primary")}
                onClick={() => void prepare()}
              >
                {readyAt ? (
                  "Check again"
                ) : (
                  <>
                    <Download size={16} />
                    Download now (940 MB)
                  </>
                )}
              </button>
            )}
          </div>
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
