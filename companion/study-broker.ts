import { quizSchema, solutionSchema } from "../src/ai/study";
import { chooseRun } from "../src/study/presentation";
import { db, getSettings, updateSettings } from "../src/core/db";
import {
  claimRun,
  createRun,
  mergeCheckpoint,
  pageRecord,
} from "../src/study/checkpoint";
import {
  MAX_ATTEMPTS,
  STUDY_VERSION,
  coursePath,
  runPlanSchema,
  runRecordSchema,
  studyContextSchema,
  type RunRecord,
} from "../src/study/model";

type Lifecycle = {
  protect?: (tab: number) => Promise<void>;
  release?: () => Promise<void>;
  close?: () => Promise<void>;
};
export function installStudyBroker(lifecycle: Lifecycle = {}) {
  let controller: chrome.runtime.Port | undefined,
    page: chrome.runtime.Port | undefined;
  const pages = new Set<chrome.runtime.Port>();
  const views = new Set<chrome.runtime.Port>();
  const sessionKeys = new Map<chrome.runtime.Port, unknown[]>();
  const readiness = () => {
    for (const p of pages)
      send(p, {
        type: "workspace-state",
        connected: !!controller && !!session,
      });
  };
  let queue: Promise<void>;
  let session = "",
    activeId = "",
    pending = "";
  queue = (async () => {
    const saved = (await chrome.storage?.session?.get("studyOwner"))
      ?.studyOwner as { session: string; activeId: string } | undefined;
    if (saved) {
      session = saved.session;
      activeId = saved.activeId;
    }
  })();
  const remember = async () => {
    await chrome.storage?.session?.set({ studyOwner: { session, activeId } });
  };
  const send = (p: chrome.runtime.Port | undefined, value: unknown) => {
    try {
      p?.postMessage(value);
    } catch {}
  };
  const publish = (r: RunRecord) => {
    send(controller, { type: "progress", record: r });
    send(page, { type: "progress", record: pageRecord(r) });
    for (const view of views) send(view, { type: "progress", record: r });
  };
  async function cancel(reason: string, stopped = false) {
    send(controller, { type: "cancel" });
    if (pending) send(page, { type: "reply", id: pending, error: reason });
    pending = "";
    send(page, { type: "pause", reason, stopped });
    await lifecycle.release?.();
    if (activeId)
      await db.transaction("rw", db.studyRuns, async () => {
        const r = await db.studyRuns.get(activeId);
        if (!r || r.status === "done" || (r.status === "stopped" && !stopped))
          return;
        r.status = stopped ? "stopped" : "paused";
        r.checkpoint.resumeAt = 0;
        r.checkpoint.message = reason;
        r.updatedAt = Date.now();
        await db.studyRuns.put(r);
        publish(r);
      });
  }
  chrome.tabs?.onRemoved?.addListener((tabId) => {
    queue = queue.then(async () => {
      const record = activeId ? await db.studyRuns.get(activeId) : undefined;
      if (
        record?.tabId === tabId &&
        ["running", "waiting"].includes(record.status)
      )
        await cancel("Study tab closed. Resume from the saved position.");
    });
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === "zenrich.archive.native") return;
    const s = port.sender;
    let url: URL;
    try {
      url = new URL(s?.url ?? "");
    } catch {
      port.disconnect();
      return;
    }
    if (s?.id !== chrome.runtime.id) {
      port.disconnect();
      return;
    }
    const isController =
      port.name === "zenrich.study.controller" &&
      url.protocol === "chrome-extension:" &&
      url.hostname === chrome.runtime.id &&
      url.pathname === "/workspace/study-runtime.html";
    const isView =
      port.name === "zenrich.study.view" &&
      url.protocol === "chrome-extension:" &&
      url.hostname === chrome.runtime.id &&
      url.pathname === "/workspace/index.html";
    const isPage =
      port.name === "zenrich.study.page" &&
      url.protocol === "https:" &&
      ["www.nnn.ed.nico", "nnn.ed.nico"].includes(url.hostname) &&
      s.frameId === 0 &&
      s.tab?.id !== undefined;
    if (!isController && !isPage && !isView) {
      port.disconnect();
      return;
    }
    if (isController) {
      if (controller) {
        send(port, {
          type: "pause",
          reason: "Another Study runtime already owns this session.",
        });
        port.disconnect();
        return;
      }
      controller = port;
    }
    let verified = false;
    port.onMessage.addListener((message) => {
      queue = queue.then(async () => {
        if (message?.type === "heartbeat") return;
        const reply = (data: unknown) =>
          send(port, { type: "reply", id: message.id, data });
        try {
          if (message?.type === "hello") {
            if (message.version !== STUDY_VERSION)
              throw new Error(
                `Version mismatch. Extension ${STUDY_VERSION}; reload this page before starting.`,
              );
            verified = true;
            if (isController) {
              if (
                typeof message.session !== "string" ||
                message.session.length > 100
              )
                throw new Error("Invalid session.");
              if (activeId && session !== message.session) {
                await cancel(
                  "Study processing restarted. Resume from the saved position.",
                );
                activeId = "";
              }
              session = message.session;
              await remember();
              for (const entries of sessionKeys.values())
                send(controller, { type: "session-keys", entries });
              for (const view of views)
                send(view, { type: "need-session-keys" });
              const record = activeId
                ? await db.studyRuns.get(activeId)
                : undefined;
              if (record) publish(record);
              readiness();
              reply({ version: STUDY_VERSION });
              return;
            }
            if (isView) {
              views.add(port);
              const record = activeId
                ? await db.studyRuns.get(activeId)
                : undefined;
              reply({ version: STUDY_VERSION, record });
              return;
            }
            pages.add(port);
            const course = coursePath(url.pathname);
            const active = activeId
              ? await db.studyRuns.get(activeId)
              : undefined;
            if (
              active &&
              active.tabId === s.tab!.id &&
              course !== active.plan.course &&
              ["running", "waiting"].includes(active.status)
            )
              await cancel(
                "You left the running course. Resume from the saved position.",
              );
            const records = course
              ? await db.studyRuns.where("plan.course").equals(course).toArray()
              : [];
            const record =
              records.find(
                (r) => r.id === activeId && r.status === "running",
              ) ?? chooseRun(records, (await getSettings()).studyRunId);
            const resume =
              !!record &&
              record.session === session &&
              !!controller &&
              record.tabId === s.tab!.id &&
              ["running", "waiting"].includes(record.status) &&
              record.id === activeId &&
              (["discovering", "navigating"].includes(record.checkpoint.phase)
                ? record.checkpoint.target === url.pathname
                : coursePath(url.pathname) === record.plan.course);
            if (resume && (!page || page === port)) {
              page = port;
              activeId = record.id;
            }
            reply({
              version: STUDY_VERSION,
              connected: !!controller && !!session,
              record: record && pageRecord(record),
              resume,
              reconcile:
                resume &&
                !["discovering", "navigating"].includes(
                  record!.checkpoint.phase,
                ),
            });
            return;
          }
          if (!verified)
            throw new Error("Version handshake required. Reload this page.");
          if (isView) {
            if (message.type === "stop") {
              if (!message.runId || message.runId === activeId)
                await cancel("Stopped from the workspace.", true);
              else
                // A browser crash can leave a durable run without a runtime
                // owner. Trusted workspace views may stop it locally; never
                // cancel a different live run or change its checkpoint.
                await db.transaction("rw", db.studyRuns, async () => {
                  const record = await db.studyRuns.get(message.runId);
                  if (!record) throw new Error("Saved Study run not found.");
                  if (record.status === "done") return;
                  record.status = "stopped";
                  record.checkpoint.resumeAt = 0;
                  record.checkpoint.message = "Stopped from the workspace.";
                  record.updatedAt = Date.now();
                  await db.studyRuns.put(record);
                });
              reply(true);
              return;
            }
            if (message.type === "session-keys") {
              if (
                !Array.isArray(message.entries) ||
                message.entries.length > 50 ||
                message.entries.some(
                  (e: any) =>
                    !e ||
                    typeof e.id !== "string" ||
                    e.id.length > 100 ||
                    typeof e.base !== "string" ||
                    e.base.length > 2000 ||
                    typeof e.key !== "string" ||
                    e.key.length > 10000,
                )
              )
                throw new Error("Invalid session credentials.");
              sessionKeys.set(port, message.entries);
              send(controller, {
                type: "session-keys",
                entries: message.entries,
              });
              reply(true);
              return;
            }
            if (message.type === "invalidate-key") {
              const settings = await getSettings();
              if (
                [
                  "primary",
                  ...(settings.studyProviders ?? []).map((p) => p.id),
                ].includes(message.profileId)
              ) {
                for (const [view, entries] of sessionKeys)
                  sessionKeys.set(
                    view,
                    entries.filter((e: any) => e.id !== message.profileId),
                  );
                send(controller, {
                  type: "invalidate-key",
                  profileId: message.profileId,
                });
                await cancel(
                  "Study connection changed. Review the connection and resume.",
                  true,
                );
              }
              reply(true);
              return;
            }
            throw new Error("Unknown Study view request.");
          }
          if (isController) {
            if (port !== controller)
              throw new Error("Workspace ownership changed.");
            if (message.type === "stop") {
              await cancel("Stopped from the workspace.", true);
              reply(true);
              return;
            }
            if (message.type === "idle") {
              const r = activeId ? await db.studyRuns.get(activeId) : undefined;
              if (
                !pending &&
                (!r || !["running", "waiting"].includes(r.status))
              ) {
                reply(true);
                await lifecycle.release?.();
                await lifecycle.close?.();
                return;
              }
              reply(false);
              return;
            }
            if (message.type === "answer") {
              if (message.request !== pending) return;
              const solution = solutionSchema.safeParse(message.solution);
              send(page, {
                type: "reply",
                id: pending,
                ...(solution.success
                  ? { data: solution.data }
                  : {
                      error: String(message.error || "Invalid answer.").slice(
                        0,
                        1000,
                      ),
                    }),
              });
              pending = "";
              return;
            }
            if (message.type === "ai-state") {
              if (
                !pending ||
                message.runId !== activeId ||
                message.request !== pending
              )
                throw new Error("This AI request is no longer active.");
              const record = await db.transaction(
                "rw",
                db.studyRuns,
                async () => {
                  const r = await db.studyRuns.get(activeId);
                  if (!r || !["running", "waiting"].includes(r.status))
                    throw new Error("Run paused.");
                  if (message.attempt) {
                    if (r.checkpoint.attempts >= MAX_ATTEMPTS)
                      throw new Error("The 500-attempt run limit was reached.");
                    r.checkpoint.attempts++;
                  }
                  if (message.retries) r.checkpoint.retries = message.retries;
                  if (message.context)
                    r.checkpoint.context = studyContextSchema.parse(
                      message.context,
                    );
                  if (message.contextError && r.checkpoint.context) {
                    r.checkpoint.context.status = "error";
                    r.checkpoint.context.error = String(
                      message.contextError,
                    ).slice(0, 5000);
                  }
                  r.checkpoint.resumeAt = message.until || 0;
                  r.checkpoint.message = String(
                    message.message || "Solving…",
                  ).slice(0, 5000);
                  r.status = r.checkpoint.resumeAt ? "waiting" : "running";
                  r.updatedAt = Date.now();
                  const valid = runRecordSchema.parse(r);
                  await db.studyRuns.put(valid);
                  return valid;
                },
              );
              publish(record);
              reply(record);
              return;
            }
            throw new Error("Unknown workspace request.");
          }
          if (message.type === "start" || message.type === "resume") {
            if (!controller || !session)
              throw new Error(
                "Preparing the workspace. Try Start again when it is ready.",
              );
            if (page) {
              const current = await db.studyRuns.get(activeId);
              if (current && ["running", "waiting"].includes(current.status))
                throw new Error(
                  "Another Study tab or run is active. Pause or stop it before starting again.",
                );
            }
            let r: RunRecord;
            if (message.type === "start") {
              r = await createRun(runPlanSchema.parse(message.plan));
            } else {
              const saved = await db.studyRuns.get(message.runId);
              if (!saved || saved.status === "done")
                throw new Error("No unfinished run found.");
              r = saved;
            }
            if (r.plan.course !== coursePath(url.pathname))
              throw new Error("Resume from the saved course.");
            await claimRun(r, session, s.tab!.id!);
            await updateSettings({ studyRunId: r.id });
            page = port;
            activeId = r.id;
            await remember();
            try {
              await lifecycle.protect?.(r.tabId);
            } catch {
              await cancel(
                "Could not protect the Study tab from automatic discard. Review the tab and resume.",
              );
              throw new Error("Could not prepare background Study.");
            }
            publish(r);
            reply(pageRecord(r));
            return;
          }
          if (message.type === "stop") {
            const record = await db.studyRuns.get(message.runId || activeId);
            if (!record || record.plan.course !== coursePath(url.pathname))
              throw new Error("No run for this course to stop.");
            if (record.id === activeId) {
              await cancel("Stopped. Resume explicitly when ready.", true);
              reply(pageRecord((await db.studyRuns.get(record.id))!));
            } else {
              record.status = "stopped";
              record.checkpoint.resumeAt = 0;
              record.checkpoint.message =
                "Stopped. Resume explicitly when ready.";
              record.updatedAt = Date.now();
              await db.studyRuns.put(record);
              reply(pageRecord(record));
            }
            return;
          }
          if (page !== port)
            throw new Error(
              "This tab does not own the run. Start or resume first.",
            );
          if (message.type === "save") {
            const next = runRecordSchema.parse(message.record);
            if (next.id !== activeId) throw new Error("Run mismatch.");
            const record = await db.transaction(
              "rw",
              db.studyRuns,
              async () => {
                const old = await db.studyRuns.get(activeId);
                if (!old) throw new Error("Checkpoint missing.");
                if (
                  next.plan.course !== old.plan.course ||
                  next.session !== session ||
                  next.tabId !== s.tab!.id
                )
                  throw new Error("Run ownership mismatch.");
                mergeCheckpoint(old, next);
                await db.studyRuns.put(next);
                return next;
              },
            );
            publish(record);
            if (!["running", "waiting"].includes(record.status))
              await lifecycle.release?.();
            reply(pageRecord(record));
            return;
          }
          if (message.type === "pause" || message.type === "stop") {
            await cancel(
              message.type === "stop"
                ? "Stopped. Resume explicitly when ready."
                : "Paused. Return to Study and resume.",
              message.type === "stop",
            );
            reply(true);
            return;
          }
          if (message.type === "solve") {
            if (!controller || pending)
              throw new Error(
                "AI is unavailable or another question is active.",
              );
            const quiz = quizSchema.parse(message.quiz),
              record = await db.studyRuns.get(activeId);
            if (!record || record.status !== "running")
              throw new Error("Run paused.");
            pending = message.id;
            send(controller, { type: "solve", id: pending, quiz, record });
            return;
          }
          throw new Error("Unknown Study request.");
        } catch (e) {
          send(port, {
            type: "reply",
            id: message?.id,
            error: e instanceof Error ? e.message : "Invalid request.",
          });
        }
      });
    });
    port.onDisconnect.addListener(() => {
      pages.delete(port);
      views.delete(port);
      sessionKeys.delete(port);
      if (controller === port) {
        controller = undefined;
        session = "";
        readiness();
        void db.studyRuns.get(activeId).then(async (r) => {
          if (r && ["running", "waiting"].includes(r.status))
            await cancel(
              "Study runtime disconnected. Resume from the saved position.",
            );
          else await lifecycle.release?.();
          await remember();
        });
      }
      if (page === port) {
        page = undefined;
        void db.studyRuns.get(activeId).then((r) => {
          if (
            !page &&
            (!r ||
              !["discovering", "navigating"].includes(r.checkpoint.phase) ||
              r.status !== "running")
          )
            void cancel(
              "Study disconnected. Review the saved position and resume.",
            );
        });
      }
    });
  });
}
