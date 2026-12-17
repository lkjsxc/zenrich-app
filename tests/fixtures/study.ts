import "./study-page";
import { StudyDOM } from "../../companion/study-dom";
import { CourseRunner } from "../../companion/course-runner";
import { newRun } from "../../src/study/model";
import type { Solution } from "../../src/ai/study";
const path = "/courses/1/chapters/2";
const mode = document.querySelector<HTMLSelectElement>("#mode")!;
const runner = new CourseRunner(
  new StudyDOM(),
  async (_q, _record, signal) => {
    _record.checkpoint.attempts++;
    if (mode.value === "slow")
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 15000);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(new Error("Stopped."));
          },
          { once: true },
        );
      });
    return {
      certain: mode.value !== "uncertain",
      explanation: "Synthetic answer for a local integration test.",
      answers: [
        { id: "q1", choices: [mode.value === "fail" ? 1 : 2], text: "" },
      ],
    } satisfies Solution;
  },
  async (record) => record,
  (record, running) => {
    const state = record.checkpoint;
    document.querySelector("#status")!.textContent =
      `${state.message} · Completed: ${state.completed} · AI calls: ${state.attempts}`;
    document.querySelector<HTMLButtonElement>("#start")!.disabled = running;
    mode.disabled = running;
  },
);
document.querySelector<HTMLButtonElement>("#start")!.onclick = () => {
  void runner.run(
    newRun({
      course: "/courses/1",
      originChapter: path,
      chapters: [{ path, title: "Synthetic chapter" }],
      start: 0,
      scope: "chapter",
      quizzes: true,
    }),
  );
};
document.querySelector<HTMLButtonElement>("#stop")!.onclick = () =>
  runner.pause();
