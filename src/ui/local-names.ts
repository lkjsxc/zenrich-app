// What the student reads about the models that run on this computer. The
// catalogue (local-speech/local_ai.py) has the files, sizes and licences.
import { useLocalModels, type LocalModel } from "../ai/local-models";

const known: Record<string, { name: string; note: string }> = {
  "nemotron-bolt": {
    name: "NVIDIA Nemotron 3.5 Bolt",
    note: "The standard model. The only one here that can also look at quiz pictures.",
  },
  "qwen35-4b": {
    name: "Qwen3.5 4B",
    note: "The smallest download and the least memory.",
  },
  "qwen4-iq2": {
    name: "Qwen4 35B A3B, compact",
    note: "A far larger model, compressed hard so that it fits in less memory. The compression costs some accuracy.",
  },
  "qwen4-ja": {
    name: "Qwen4 35B A3B, Japanese technical",
    note: "The same large model, tuned by satoyon2026 for Japanese technical writing.",
  },
  "qwen4-q4": {
    name: "Qwen4 35B A3B",
    note: "The same large model with lighter compression, closer to the original. Needs the most memory.",
  },
};

export const localModelName = (id: string, base = "") =>
  known[id]?.name ?? (base || "Local model");
export const localModelNote = (m: LocalModel) =>
  known[m.id]?.note ??
  (m.tunedBy
    ? `${m.base} tuned by ${m.tunedBy}${m.tunedFor ? ` for ${m.tunedFor}` : ""}.`
    : "");

export function formatBytes(n: number) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}

const GIB = 1024 ** 3;
const sold = [8, 16, 24, 32, 48, 64, 96, 128];
/** The computer to look for: the model, 4 GB for the rest, as memory is sold. */
export function computerMemory(m: Pick<LocalModel, "memoryBytes">) {
  const need = m.memoryBytes / GIB + 4;
  return sold.find((size) => size >= need) ?? Math.ceil(need);
}

/** Why a model does not suit this computer, or what to expect of it. */
export function fitNote(
  m: LocalModel,
  machine: { ramBytes?: number; freeDiskBytes?: number },
) {
  const free = machine.freeDiskBytes;
  if (m.state.at !== "ready" && free !== undefined && free < m.downloadBytes)
    return `Not enough free disk space: ${formatBytes(free)} left.`;
  const ram = machine.ramBytes && Math.round(machine.ramBytes / GIB);
  if (m.fit === "too-big")
    return ram && ram < computerMemory(m)
      ? `This computer has ${ram} GB of memory. The model may fail to start or slow everything down.`
      : "This computer may not have room for it.";
  if (m.fit === "slow") return "Runs here, but answers will take a while.";
  return "";
}

/** The model chosen for this computer: its name now, its size once known. */
export function useLocalModel() {
  const { models, selectedId } = useLocalModels();
  const model = models.find((m) => m.id === selectedId);
  return { name: localModelName(selectedId, model?.base), model };
}
