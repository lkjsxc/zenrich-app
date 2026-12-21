import { isLocalProvider } from "../ai/local-provider";
import { credentials } from "../ai/credentials";
import { quizSchema } from "../ai/study";
import { getSettings } from "../core/db";
import { prepareQuizContext } from "./context";
import { STUDY_VERSION, type RunRecord } from "./model";
import { checkStudyProfiles, studyProfiles } from "./connections";
import { solveWithPool } from "./pool";
import { answerOrFallback, noteExcerpts, waitsForCooldown } from "./answer";
import { fitQuizNotes } from "./excerpts";
import { portRPC } from "./rpc";

/** Owned by the offscreen document, never a React view or a workspace tab. */
export function startStudyRuntime() {
  const session = crypto.randomUUID();
  let channel: chrome.runtime.Port;
  let rpc: ReturnType<typeof portRPC>;
  let current: AbortController | undefined;
  let work: Promise<void> = Promise.resolve();
  let active = false;
  let activeProfiles: string[] = [];
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const idleWhenFinished = () => {
    clearTimeout(idle);
    if (!active && !current)
      idle = setTimeout(() => {
        void rpc.call("idle").catch(() => {});
      }, 1000);
  };
  const running = (value: boolean) => {
    active = value;
    clearInterval(heartbeat);
    clearTimeout(idle);
    if (active)
      heartbeat = setInterval(() => {
        try {
          channel.postMessage({ type: "heartbeat" });
        } catch {}
      }, 20000);
    else {
      current?.abort();
      idleWhenFinished();
    }
  };
  credentials.onInvalidate((id) => {
    if (activeProfiles.includes(id)) {
      current?.abort();
      void rpc.call("stop").catch(() => {});
    }
  });
  const solve = async (
    message: any,
    port: chrome.runtime.Port,
    calls: ReturnType<typeof portRPC>,
  ) => {
    const control = new AbortController();
    current = control;
    const record = message.record as RunRecord;
    const save = (data: Record<string, unknown>) =>
      calls.call(
        "ai-state",
        {
          ...data,
          runId: record.id,
          request: message.id,
        },
        control.signal,
      );
    try {
      const quiz = quizSchema.parse(message.quiz);
      const signal = control.signal;
      const solution = await answerOrFallback(quiz, signal, async (seen) => {
        const settings = await getSettings();
        if (!isLocalProvider(settings.provider)) await credentials.restore();
        signal.throwIfAborted();
        const profiles = studyProfiles(settings);
        checkStudyProfiles(profiles);
        activeProfiles = profiles
          .filter((p) => !isLocalProvider(p.provider))
          .map((p) => p.id);
        await save({
          context: {
            status: "preparing",
            sources: [],
            fingerprint: "",
            prompt: "",
          },
          message: "Preparing the preceding lecture…",
        });
        const { notes, context } = await prepareQuizContext(
          record,
          quiz,
          signal,
          (message) => save({ message }).then(() => {}),
        );
        const fitted = fitQuizNotes(
          quiz,
          notes,
          profiles.map((p) => p.provider.contextChars),
        );
        seen.notes = fitted.notes;
        signal.throwIfAborted();
        await save({
          context,
          message: fitted.excerpted
            ? "The lecture exceeds the connection's budget. Solving with its most related passages…"
            : "Lecture and materials ready. Solving with the complete source text…",
        });
        const answer = await solveWithPool(
          profiles,
          quiz,
          record,
          fitted.notes,
          signal,
          save,
          { noWait: !waitsForCooldown(quiz) },
        );
        return noteExcerpts(answer, fitted);
      });
      control.signal.throwIfAborted();
      port.postMessage({ type: "answer", request: message.id, solution });
    } catch (error) {
      if (!control.signal.aborted) {
        const reason = error instanceof Error ? error.message : "Study failed.";
        await save({ contextError: reason, message: reason }).catch(() => {});
        try {
          port.postMessage({
            type: "answer",
            request: message.id,
            error: reason,
          });
        } catch {}
      }
    } finally {
      if (current === control) current = undefined;
      idleWhenFinished();
    }
  };
  const connect = async () => {
    const port = chrome.runtime.connect({ name: "zenrich.study.controller" });
    channel = port;
    const calls = portRPC(port, (message) => {
      if (message.type === "cancel" || message.type === "pause") {
        running(false);
        return;
      }
      if (message.type === "progress") {
        running(["running", "waiting"].includes(message.record.status));
        return;
      }
      if (message.type === "invalidate-key") {
        credentials.useSession(message.profileId, "", "");
        return;
      }
      if (message.type === "session-keys") {
        for (const entry of message.entries ?? [])
          credentials.useSession(entry.id, entry.base, entry.key);
        return;
      }
      if (message.type !== "solve") return;
      // Serializing cleanup prevents a resumed download racing an aborted one.
      const owner = channel;
      work = work
        .then(async () => {
          if (owner === channel && active) await solve(message, port, calls);
        })
        .catch(() => {});
    });
    rpc = calls;
    port.onDisconnect.addListener(() => {
      if (channel !== port) return;
      current?.abort();
      clearInterval(heartbeat);
      clearTimeout(idle);
      setTimeout(() => {
        void connect().catch(() => {});
      }, 500);
    });
    if (!isLocalProvider((await getSettings()).provider))
      await credentials.restore();
    await calls.call("hello", { version: STUDY_VERSION, session });
    // Preparation itself does not start playback or make an AI request.
    if (!active)
      idle = setTimeout(() => {
        void calls.call("idle").catch(() => {});
      }, 20000);
  };
  void connect().catch(() => {});
}
