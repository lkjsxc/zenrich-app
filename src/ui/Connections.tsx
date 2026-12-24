import { useEffect, useMemo, useRef, useState } from "react";
import { Cpu, KeyRound } from "lucide-react";
import { useApp } from "./context";
import { isDesktop } from "../core/desktop-browser";
import { Field } from "./shared";
import { credentials } from "../ai/credentials";
import { keyLabel, useKeyState } from "../ai/useCredentials";
import { endpoint, isLoopback } from "../ai/endpoint";
import { updateSettings } from "../core/db";
import type { Provider, Protocol } from "../core/schema";
import type { ProviderProfile } from "../study/model";
import { useStudySession } from "../study/session";
import { solveQuiz } from "../ai/study";
import { isLocalProvider, localProvider, localSupported } from "../ai/local";
import { localAiReady, useLocalAi } from "../ai/useLocalAi";
import {
  AiChoice,
  LOCAL_MODEL_NAME,
  LocalAiPanel,
  localAiBadge,
} from "./AiSetup";
const bases: Record<Protocol, string> = {
  openai: "https://api.openai.com/v1",
  responses: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  anthropic: "https://api.anthropic.com/v1",
};
export function ConnectionSummary({ profile }: { profile: ProviderProfile }) {
  return isLocalProvider(profile.provider) ? (
    <LocalSummary />
  ) : (
    <KeySummary profile={profile} />
  );
}
function LocalSummary() {
  const ai = useLocalAi();
  return (
    <div className="connection-summary">
      <Cpu size={17} />
      <div>
        <strong>This computer</strong>
        <small>{LOCAL_MODEL_NAME}</small>
      </div>
      <span className={"badge " + (localAiReady(ai) ? "ok" : "")}>
        {localAiBadge(ai)}
      </span>
    </div>
  );
}
function KeySummary({ profile }: { profile: ProviderProfile }) {
  const state = useKeyState(profile.id, profile.provider.baseUrl);
  return (
    <div className="connection-summary">
      <KeyRound size={17} />
      <div>
        <strong>{profile.label}</strong>
        <small>
          {profile.provider.model || "Choose a model in connection settings"}
        </small>
      </div>
      <span className="badge">{keyLabel(state)}</span>
    </div>
  );
}
function ConnectionEditor({
  profile,
  onSave,
}: {
  profile: ProviderProfile;
  onSave: (p: Provider) => Promise<void>;
}) {
  const [provider, setProvider] = useState(profile.provider),
    [key, setKey] = useState("");
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const keyState = useKeyState(profile.id, provider.baseUrl),
    session = useStudySession();
  const control = useRef<AbortController | null>(null);
  useEffect(() => {
    setProvider(profile.provider);
    setKey("");
  }, [profile.provider]);
  useEffect(() => () => control.current?.abort(), []);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Connection could not be saved. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const save = (persist: boolean) =>
    act(async () => {
      const base = endpoint(provider.baseUrl);
      if (!provider.model.trim()) throw new Error("Enter a model ID.");
      const local = isLoopback(base);
      if (
        persist &&
        (key.trim() || credentials.key(profile.id, base) || !local)
      )
        await credentials.save(profile.id, base, key);
      else if (!persist) {
        if (!key.trim() && !credentials.key(profile.id, base) && !local)
          throw new Error("Enter a key for this connection.");
        if (key.trim()) credentials.useSession(profile.id, base, key);
      }
      await onSave({
        ...provider,
        baseUrl: base,
        model: provider.model.trim(),
      });
      setKey("");
      setMessage(
        persist
          ? "Connection saved. No request was sent."
          : "Connection ready for this session. An active background Study run can retain the key until it ends. No request was sent.",
      );
    });
  const hasKey = ["Saved", "Session only"].includes(keyState);
  const local = isLoopback(provider.baseUrl);
  const edited =
    provider.baseUrl !== profile.provider.baseUrl ||
    provider.protocol !== profile.provider.protocol ||
    provider.model !== profile.provider.model;
  const isFree =
    provider.baseUrl.includes("openrouter.ai") && !!provider.freeOnly;
  const preset = () => {
    setProvider({
      ...provider,
      protocol: "openai",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "nvidia/nemotron-3-ultra-550b-a55b:free",
      freeOnly: true,
      maxTokens: 4096,
    });
    setKey("");
  };
  const test = () =>
    act(async () => {
      // The test uses the saved connection, not unsaved fields.
      if (edited) throw new Error("Save the connection first, then test it.");
      if (
        !(hasKey || keyState === "Optional") ||
        isLocalProvider(profile.provider)
      )
        throw new Error("Save a key first, then test the connection.");
      const c = new AbortController();
      control.current = c;
      const unsubscribe = credentials.onInvalidate((id) => {
        if (id === profile.id) c.abort();
      });
      const timer = setTimeout(() => c.abort(), 60000);
      try {
        const answer = await solveQuiz(
          profile.provider,
          {
            title: "Zenrich connection check",
            statement: "What is 2 + 2?",
            questions: [
              {
                id: "q1",
                text: "Choose one answer.",
                kind: "single",
                options: ["3", "4", "5", "6"],
              },
            ],
          },
          "",
          c.signal,
          credentials.key(profile.id, profile.provider.baseUrl),
        );
        if (answer.answers[0].choices[0] !== 2)
          throw new Error(
            "The connection responded, but the test answer was wrong. Try another model under Advanced.",
          );
        setMessage(
          "It works. The provider answered a sample question. No university data was sent.",
        );
      } finally {
        clearTimeout(timer);
        unsubscribe();
        control.current = null;
      }
    });
  return (
    <form
      className="connection-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save(true);
      }}
    >
      <div className="section-heading">
        <h3>{profile.label}</h3>
        <span
          className={"badge " + (hasKey ? "ok" : "")}
          title="Where the key for this connection lives"
        >
          {keyLabel(keyState)}
        </span>
      </div>
      <fieldset disabled={busy || session.armed}>
        {profile.id === "primary" && (
          <div className="preset-card">
            <p>
              <strong>Simplest start:</strong> OpenRouter offers free AI models.
              Create a free account at{" "}
              <a
                href="https://openrouter.ai/keys"
                target="_blank"
                rel="noreferrer"
              >
                openrouter.ai/keys
              </a>
              , make a key, and paste it below.{" "}
              {isDesktop()
                ? "Zenrich uses it for the AI assistant and only sends text when you ask."
                : "Zenrich uses it for quiz answers in Study and for the AI assistant, and only sends text when you ask or start a run."}
            </p>
            <button
              type="button"
              className={"button " + (isFree ? "secondary" : "primary")}
              onClick={preset}
              disabled={isFree}
            >
              {isFree ? "Free preset selected" : "Use the free preset"}
            </button>
          </div>
        )}
        <Field
          label={
            hasKey
              ? "Replace API key"
              : keyState === "Optional"
                ? "API key (optional)"
                : "API key"
          }
          hint={
            keyState === "Saved"
              ? "Saved keys are never shown again. Leave blank to keep the current key."
              : keyState === "Optional"
                ? "Leave blank if the server on this computer needs no key. A key saved for another service is not sent to it."
                : "Paste the key from your provider. It stays in this browser profile."
          }
        >
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </Field>
        <div className="button-row">
          <button className="button primary" type="submit">
            {busy && !control.current ? "Saving…" : "Save connection"}
          </button>
          <button
            className="button secondary"
            type="button"
            onClick={() => void save(false)}
          >
            Use for this session only
          </button>
        </div>
        <p className="storage-disclosure">
          Saved keys have no extra password: anyone with access to this browser
          profile could use them. They are left out of backups and never synced.
        </p>
        <details className="advanced">
          <summary>Advanced</summary>
          <div className="form-row">
            <Field label="API format">
              <select
                value={provider.protocol}
                onChange={(e) => {
                  const protocol = e.target.value as Protocol;
                  setProvider({
                    ...provider,
                    protocol,
                    baseUrl: bases[protocol],
                    model: "",
                    freeOnly: false,
                  });
                  setKey("");
                }}
              >
                <option value="openai">OpenAI-compatible chat</option>
                <option value="responses">OpenAI Responses</option>
                <option value="gemini">Google Gemini</option>
                <option value="anthropic">Anthropic Messages</option>
              </select>
            </Field>
            <Field label="Model ID">
              <input
                maxLength={200}
                value={provider.model}
                onChange={(e) =>
                  setProvider({ ...provider, model: e.target.value })
                }
              />
            </Field>
          </div>
          <Field
            label="API endpoint"
            hint="A key only works with the endpoint it was saved for."
          >
            <input
              type="url"
              value={provider.baseUrl}
              onChange={(e) => {
                setProvider({ ...provider, baseUrl: e.target.value });
                setKey("");
              }}
            />
          </Field>
          <Field label="Maximum response tokens">
            <input
              type="number"
              min={100}
              max={32000}
              value={provider.maxTokens}
              onChange={(e) =>
                setProvider({ ...provider, maxTokens: Number(e.target.value) })
              }
            />
          </Field>
          <Field
            label="Source budget (characters)"
            hint="The complete question and materials must fit. No source text is silently shortened."
          >
            <input
              type="number"
              min={1000}
              max={200000}
              value={provider.contextChars}
              onChange={(e) =>
                setProvider({
                  ...provider,
                  contextChars: Number(e.target.value),
                })
              }
            />
          </Field>
          <Field label="Study preferences">
            <textarea
              rows={3}
              value={provider.instruction}
              onChange={(e) =>
                setProvider({ ...provider, instruction: e.target.value })
              }
            />
          </Field>
          <label className="check-line">
            <input
              type="checkbox"
              checked={!!provider.freeOnly}
              onChange={(e) =>
                setProvider({ ...provider, freeOnly: e.target.checked })
              }
            />
            OpenRouter free models only
          </label>
        </details>
      </fieldset>
      <div className="button-row connection-tools">
        <button
          className="button secondary"
          type="button"
          disabled={busy || session.armed}
          onClick={() => void test()}
        >
          Test connection
        </button>
        {busy && control.current && (
          <button
            type="button"
            className="text-link"
            onClick={() => control.current?.abort()}
          >
            Cancel test
          </button>
        )}
        {keyState === "Storage unavailable" && (
          <button
            type="button"
            className="text-link"
            onClick={() => void act(() => credentials.refresh())}
          >
            Retry storage
          </button>
        )}
        <button
          className="text-link danger"
          type="button"
          disabled={
            busy ||
            ["Not set", "Loading"].includes(keyState) ||
            (keyState === "Optional" && !credentials.has(profile.id))
          }
          onClick={() => {
            if (!confirm("Delete the saved key? Related Study activity stops."))
              return;
            void act(async () => {
              await credentials.remove(profile.id);
              setKey("");
              setMessage("Key deleted. Related Study activity was stopped.");
            });
          }}
        >
          Delete key
        </button>
      </div>
      {session.armed && (
        <p className="muted small">
          Stop the Study connection before editing its settings. Deleting a key
          stops it immediately.
        </p>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {friendly(error, local)}
        </p>
      )}
      <p className="connection-feedback" role="status">
        {message}
      </p>
    </form>
  );
}
function friendly(message: string, local: boolean) {
  if (local && /\b(401|403)\b|unauthor|forbidden/i.test(message))
    return "The server on this computer did not accept the request. If it needs a key, enter it above and save.";
  if (/\b(401|403)\b|unauthor|invalid.{0,12}key|forbidden/i.test(message))
    return "The provider did not accept this key. Check that you copied all of it and that it belongs to this provider.";
  if (/\b429\b|rate.?limit|quota/i.test(message))
    return "The provider says the limit was reached. Try again later or choose another model.";
  if (
    /failed to fetch|network|cors|load failed|error sending request/i.test(
      message,
    )
  )
    return local
      ? "Zenrich could not reach the server on this computer. Check that it is running and that the API endpoint is right."
      : "Zenrich could not reach the provider. Check your internet connection. Some providers block requests from a browser; the desktop app avoids that.";
  return message;
}
// Where an online connection starts when the student leaves local AI: the
// free OpenRouter preset, so a pasted key is all that is missing.
const onlineStart = (instruction: string): Provider => ({
  protocol: "openai",
  baseUrl: "https://openrouter.ai/api/v1",
  model: "nvidia/nemotron-3-ultra-550b-a55b:free",
  freeOnly: true,
  maxTokens: 4096,
  contextChars: 16000,
  instruction,
});
export function Connections() {
  const { settings, run } = useApp(),
    [project, setProject] = useState("");
  const session = useStudySession();
  const local = isLocalProvider(settings.provider);
  // The choice shows at once; the saved provider changes when the student
  // saves an online connection, or at once when choosing this computer.
  const [wantLocal, setWantLocal] = useState(local);
  useEffect(() => setWantLocal(local), [local]);
  const choose = (next: boolean) => {
    setWantLocal(next);
    if (next && !local)
      void run(() =>
        updateSettings({
          provider: {
            ...localProvider,
            instruction: settings.provider.instruction,
          },
        }),
      );
  };
  return (
    <div className="connections">
      <AiChoice local={wantLocal} onChange={choose} disabled={session.armed} />
      {wantLocal ? (
        <LocalAiPanel />
      ) : (
        <>
          {local && (
            <p className="notice small">
              Zenrich keeps using this computer until you save an online
              connection below. Saved keys stay when you switch.
            </p>
          )}
          <OnlineConnections project={project} setProject={setProject} />
        </>
      )}
    </div>
  );
}
function OnlineConnections({
  project,
  setProject,
}: {
  project: string;
  setProject: (p: string) => void;
}) {
  const { settings, run } = useApp();
  const session = useStudySession();
  // Memoized: the editor resets its fields whenever this object changes.
  const provider = useMemo(
    () =>
      isLocalProvider(settings.provider)
        ? onlineStart(settings.provider.instruction)
        : settings.provider,
    [settings.provider],
  );
  return (
    <>
      <ConnectionEditor
        profile={{
          id: "primary",
          label: localSupported() ? "Online connection" : "Primary connection",
          provider,
        }}
        onSave={(provider) => updateSettings({ provider })}
      />
      {(settings.studyProviders ?? []).map((p) => (
        <ConnectionEditor
          key={p.id}
          profile={p}
          onSave={(provider) =>
            updateSettings({
              studyProviders: settings.studyProviders!.map((x) =>
                x.id === p.id ? { ...x, provider } : x,
              ),
            })
          }
        />
      ))}
      <details className="fallback-settings">
        <summary>Free fallback connection</summary>
        <p>
          Use only a dedicated Google project that AI Studio shows as Free tier,
          with no billing account. Tier 1 keys are not eligible.
        </p>
        <Field label="Verified unbilled Google project ID">
          <input
            value={project}
            disabled={session.armed}
            onChange={(e) => setProject(e.target.value)}
          />
        </Field>
        <button
          className="button secondary"
          disabled={
            session.armed || !/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(project)
          }
          onClick={() =>
            void run(() =>
              updateSettings({
                studyProviders: [
                  {
                    id: "gemini-free",
                    label: "Gemini free fallback",
                    provider: {
                      ...provider,
                      protocol: "gemini",
                      baseUrl: bases.gemini,
                      model: "gemini-3.8-flash",
                      freeOnly: false,
                    },
                    freeTier: { project, verifiedAt: Date.now() },
                  },
                ],
              }),
            )
          }
        >
          I verified Free tier; add connection
        </button>
        {!!settings.studyProviders?.length && (
          <button
            className="text-link danger"
            onClick={() =>
              void run(async () => {
                for (const p of settings.studyProviders ?? [])
                  await credentials.remove(p.id);
                await updateSettings({ studyProviders: [] });
              })
            }
          >
            Remove fallback and its key
          </button>
        )}
      </details>
    </>
  );
}
