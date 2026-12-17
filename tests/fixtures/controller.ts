import { newRun, STUDY_VERSION } from "../../src/study/model";
if (location.hostname !== "127.0.0.1" || location.port !== "4174")
  throw new Error("Use port 4174 for controller QA.");
const r = newRun({
  course: "/courses/100",
  chapters: [
    {
      path: "/courses/100/chapters/5",
      title: "5. Listening, observation and the ethics of fieldwork",
    },
  ],
  originChapter: "/courses/100/chapters/5",
  start: 0,
  scope: "course",
  quizzes: true,
});
r.checkpoint.message =
  "Official face authentication is required. Complete it on Study, then resume.";
r.checkpoint.completed = 7;
r.checkpoint.labels = ["How to record a field interview"];
Object.defineProperty(window, "chrome", {
  configurable: true,
  value: {
    runtime: {
      id: "synthetic-qa",
      getURL: () => "/qa.html#/study",
      connect: () => {
        const listeners: ((m: unknown) => void)[] = [];
        return {
          onMessage: {
            addListener: (fn: (m: unknown) => void) => listeners.push(fn),
            removeListener: () => {},
          },
          onDisconnect: { addListener: () => {}, removeListener: () => {} },
          disconnect: () => {},
          postMessage: (m: { type: string; id: string }) => {
            if (m.type === "heartbeat") return;
            if (m.type === "stop") {
              r.status = "stopped";
              r.checkpoint.message = "Stopped. Resume explicitly when ready.";
            }
            queueMicrotask(() =>
              listeners.forEach((fn) =>
                fn({
                  type: "reply",
                  id: m.id,
                  data:
                    m.type === "hello"
                      ? {
                          version: STUDY_VERSION,
                          connected: false,
                          record: r,
                          resume: false,
                        }
                      : r,
                }),
              ),
            );
          },
        };
      },
    },
  },
});
await import("../../companion/content");
