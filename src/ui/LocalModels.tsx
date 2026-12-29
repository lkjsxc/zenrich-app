// Settings → AI and transcription: which model answers on this computer.
import { Download, Square, Trash2 } from "lucide-react";
import {
  cancelDownload,
  download,
  localModels,
  refreshModels,
  remove,
  select,
  useLocalModels,
  type LocalModel,
} from "../ai/local-models";
import {
  computerMemory,
  fitNote,
  formatBytes,
  localModelName,
  localModelNote,
} from "./local-names";
import { checkLocalAi } from "../ai/useLocalAi";
import { ExternalLink, Message } from "./shared";

const failures: Record<string, string> = {
  disk: "The download stopped: the disk is full.",
  verification: "The downloaded file was damaged and was removed. Try again.",
  download: "The download stopped. Check your internet connection.",
  remove: "The model could not be deleted. Try again.",
};

/** Downloads a model and then uses it: that is why it was downloaded. */
async function get(id: string) {
  await download(id);
  if (localModels().models.find((m) => m.id === id)?.state.at === "ready")
    await select(id);
}

function Row({
  model: m,
  chosen,
  machine,
}: {
  model: LocalModel;
  chosen: boolean;
  machine: Parameters<typeof fitNote>[1];
}) {
  const name = localModelName(m.id, m.base);
  const at = m.state.at;
  const loading = at === "downloading" || at === "verifying";
  const warning = fitNote(m, machine);
  const noRoom =
    at !== "ready" &&
    machine.freeDiskBytes !== undefined &&
    machine.freeDiskBytes < m.downloadBytes;
  const percent =
    m.state.at === "downloading" && m.state.total
      ? Math.floor((m.state.done / m.state.total) * 100)
      : undefined;
  return (
    <li className="local-model" data-selected={chosen || undefined}>
      <label>
        <input
          type="radio"
          name="local-model"
          checked={chosen}
          disabled={at !== "ready" && !chosen}
          onChange={() => void select(m.id)}
        />
        <span>
          <strong>{name}</strong>
          {m.isDefault && <span className="badge">Standard</span>}
          {chosen && at === "ready" && <span className="badge ok">In use</span>}
        </span>
      </label>
      <div className="local-model-text">
        <p>{localModelNote(m)}</p>
        <p className="local-model-facts">
          {formatBytes(m.downloadBytes)} download · for a computer with{" "}
          {computerMemory(m)} GB of memory or more
        </p>
        {warning && <p className="local-model-warning">{warning}</p>}
        {loading && (
          <>
            <div
              className="meter"
              data-indeterminate={percent === undefined || undefined}
              role="progressbar"
              aria-label={`Download of ${name}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <span
                style={
                  percent === undefined ? undefined : { width: `${percent}%` }
                }
              />
            </div>
            <p className="local-progress-line" role="status">
              {m.state.at === "downloading"
                ? `${formatBytes(m.state.done)} of ${formatBytes(m.state.total)} · ${percent ?? 0}%`
                : "Checking the download…"}
            </p>
          </>
        )}
        {m.state.at === "failed" && (
          <Message
            role="alert"
            text={failures[m.state.code] ?? failures.download}
          />
        )}
        <p className="local-model-facts">
          {m.quant} · licence {m.licence} ·{" "}
          <ExternalLink href={m.sourceUrl}>Hugging Face</ExternalLink>
        </p>
      </div>
      <div className="local-model-action">
        {loading ? (
          <button
            type="button"
            className="button secondary"
            aria-label={`Cancel the download of ${name}`}
            onClick={() => cancelDownload(m.id)}
          >
            <Square size={14} aria-hidden="true" />
            Cancel
          </button>
        ) : at === "ready" ? (
          <button
            type="button"
            className="button quiet"
            aria-label={`Delete ${name}`}
            title={`Frees ${formatBytes(m.downloadBytes)}`}
            onClick={() => {
              if (
                confirm(
                  `Delete ${name} from this computer? You can download it again.`,
                )
              )
                void remove(m.id);
            }}
          >
            <Trash2 size={15} aria-hidden="true" />
            Delete
          </button>
        ) : (
          <button
            type="button"
            className={"button " + (chosen ? "primary" : "secondary")}
            aria-label={`Download ${name}`}
            disabled={noRoom}
            onClick={() => void get(m.id)}
          >
            <Download size={15} aria-hidden="true" />
            Download
          </button>
        )}
      </div>
    </li>
  );
}

/** `told`: the panel around it already says that the helper did not answer. */
export function LocalModels({ told }: { told: boolean }) {
  const { models, machine, selectedId, code } = useLocalModels();
  if (!models.length)
    return code ? (
      <div className="button-row">
        {!told && (
          <Message
            role="alert"
            text="The list of models could not be read. Restart Zenrich if this stays."
          />
        )}
        <button
          type="button"
          className="button secondary"
          onClick={() => {
            void refreshModels();
            void checkLocalAi();
          }}
        >
          Check again
        </button>
      </div>
    ) : null;
  return (
    <fieldset className="local-models">
      <legend>Model on this computer</legend>
      <p className="muted small">
        Answers in AI assistant, summaries, review cards and Study quizzes come
        from the model in use. A new download is used as soon as it is ready.
      </p>
      <ul>
        {models.map((m) => (
          <Row
            key={m.id}
            model={m}
            chosen={m.id === selectedId}
            machine={machine}
          />
        ))}
      </ul>
    </fieldset>
  );
}
