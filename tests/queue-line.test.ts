import { expect, it } from "vitest";
import { enqueueJob, jobs } from "../src/ai/queue";
import { queueLine } from "../src/ui/queue-line";

it("says what goes first, then nothing once it is its turn", async () => {
  const finish: (() => void)[] = [];
  const wait = () => new Promise<void>((r) => finish.push(r));
  const signal = new AbortController().signal;
  const line = (key: string) =>
    queueLine(
      jobs().find((j) => j.key === key),
      jobs(),
    );
  const all = [
    enqueueJob({ key: "quiz", kind: "quiz", lane: "local" }, signal, wait),
    enqueueJob(
      { key: "ai-prepare", kind: "other", lane: "local" },
      signal,
      wait,
    ),
    enqueueJob({ key: "chat", kind: "chat", lane: "local" }, signal, wait),
    enqueueJob({ key: "cards", kind: "cards", lane: "online" }, signal, wait),
  ];
  expect(line("quiz")).toBe("");
  expect(line("cards")).toBe("");
  expect(line("chat")).toBe("Queued, 2 ahead: a Study quiz, the AI download");
  finish.shift()!();
  await all[0];
  expect(line("chat")).toBe("Queued, 1 ahead: the AI download");
  // The online request started before the download's turn came.
  finish.splice(0).forEach((f) => f());
  await all[1];
  expect(line("chat")).toBe("");
  finish.splice(0).forEach((f) => f());
  await Promise.all(all);
  expect(jobs()).toEqual([]);
});
