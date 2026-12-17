import { useEffect, useState } from "react";
import { useApp } from "./context";
import { Field } from "./shared";
import { updateSettings } from "../core/db";
import { credentials } from "../ai/credentials";
import { useKeyState } from "../ai/useCredentials";
import { endpoint } from "../ai/endpoint";
import { DEFAULT_SPEECH, SPEECH_ID } from "../ai/transcription";
export function SpeechConnection({ disabled }: { disabled: boolean }) {
  const { settings } = useApp();
  const [config, setConfig] = useState(settings.speech ?? DEFAULT_SPEECH),
    [key, setKey] = useState(""),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const state = useKeyState(SPEECH_ID, config.baseUrl);
  useEffect(() => {
    setConfig(settings.speech ?? DEFAULT_SPEECH);
    setKey("");
  }, [settings.speech]);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save connection.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="speech-connection">
      <summary>
        Advanced speech connection · {settings.speech?.model ?? DEFAULT_SPEECH.model} ·{" "}
        {state}
      </summary>
      <form
        className="connection-editor"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            const baseUrl = endpoint(config.baseUrl),
              model = config.model.trim();
            if (!model) throw new Error("Enter a speech model ID.");
            const local = ["localhost", "127.0.0.1", "[::1]"].includes(
              new URL(baseUrl).hostname,
            );
            if (key.trim() || credentials.key(SPEECH_ID, baseUrl))
              await credentials.save(SPEECH_ID, baseUrl, key);
            else if (!local)
              throw new Error(
                "Enter the speech provider's key. The Study key is not reused.",
              );
            await updateSettings({ speech: { baseUrl, model } });
            setKey("");
            setMessage("Speech connection saved. No audio was sent.");
          });
        }}
      >
        <p>
          Use the local Qwen3-ASR helper, or an OpenAI-compatible
          audio/transcriptions service. OpenRouter's chat models are not speech
          endpoints.
        </p>
        <fieldset disabled={disabled || busy}>
          <button
            type="button"
            className="button quiet"
            onClick={() => {
              setConfig(DEFAULT_SPEECH);
              setKey("");
            }}
          >
            Use local Qwen3-ASR
          </button>
          <div className="form-row">
            <Field label="Speech API base URL">
              <input
                type="url"
                required
                value={config.baseUrl}
                onChange={(e) => {
                  setConfig({ ...config, baseUrl: e.target.value });
                  setKey("");
                }}
              />
            </Field>
            <Field label="Speech model ID">
              <input
                required
                value={config.model}
                onChange={(e) =>
                  setConfig({ ...config, model: e.target.value })
                }
              />
            </Field>
          </div>
          <Field
            label={
              state === "Saved"
                ? "Replace saved speech key (leave blank to keep)"
                : "Speech API key or local token"
            }
          >
            <input
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </Field>
          <p className="footnote">
            Saved separately in this browser profile and bound to this endpoint.
            Excluded from backups. Anyone with profile access may use the key.
            Saving never starts transcription.
          </p>
          <div className="button-row">
            <button className="button secondary">Save speech connection</button>
            <button
              type="button"
              className="button quiet"
              onClick={() =>
                void act(async () => {
                  await credentials.remove(SPEECH_ID);
                  setKey("");
                  setMessage("Speech key removed.");
                })
              }
            >
              Delete speech key
            </button>
          </div>
        </fieldset>
        <p className="footnote">
          The local helper must be running on this computer. See the included
          local-speech/README.md for setup. It does not run on a phone's
          localhost. Remote providers may charge; this speech connection is
          separate from Study's free-only models.
        </p>
        {message && <p role="status">{message}</p>}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
      </form>
    </details>
  );
}
