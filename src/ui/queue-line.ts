// What a waiting request says: never a refusal, only its place in the queue.
import type { AiJob } from "../ai/queue";

const names: Record<AiJob["kind"], string> = {
  chat: "the assistant's answer",
  summary: "a summary",
  cards: "review cards",
  quiz: "a Study quiz",
  other: "another request",
};
const nameOf = (job: AiJob) =>
  job.key === "ai-prepare" ? "the AI download" : names[job.kind];

/** "Queued, 2 ahead: a Study quiz, a summary", or "" once it runs. */
export function queueLine(job: AiJob | undefined, jobs: readonly AiJob[]) {
  if (job?.state !== "queued") return "";
  const ahead = jobs.filter((j) => j.lane === job.lane && j.ahead < job.ahead);
  const what = [...new Set(ahead.map(nameOf))].join(", ");
  return `Queued, ${job.ahead} ahead${what ? `: ${what}` : ""}`;
}
