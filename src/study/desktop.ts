import { logQuiz } from "./quiz-log";
import { useSyncExternalStore } from "react";
import { db, getSettings, updateSettings } from "../core/db";
import { changeSignal, desktopChanges } from "../core/desktop-changes";
import { browserAction, browserViews } from "../core/desktop-browser";
import { siteOf } from "../core/browser-tabs";
import {
  desktopTask,
  desktopTaskBusy,
  collectorIdle,
} from "../archive/desktop-client";
import { credentials } from "../ai/credentials";
import type { PictureSource } from "../ai/pictures";
import { isLocalProvider } from "../ai/local-provider";
import { quizSchema, type Solution } from "../ai/study";
import { createFollower, useFollower } from "./follow";
import {
  applyAiState,
  claimRun,
  mergeCheckpoint,
  pageRecord,
  type AiState,
} from "./checkpoint";
import { preparedQuizNotes } from "./context";
import { checkStudyProfiles, studyProfiles } from "./connections";
import { solveWithPool } from "./pool";
import { answerOrFallback, noteExcerpts, waitsForCooldown } from "./answer";
import {
  arrivedAt,
  coursePath,
  newRun,
  runPlanSchema,
  runRecordSchema,
  type RunRecord,
} from "./model";

/**
 * Study inside the desktop app's own university tab. The packaged runner
 * (companion/tab-runner.ts) drives the page from Zenrich's isolated world;
 * this controller is the workspace half that the Edge extension's broker is
 * there: it owns the saved run, applies the same checkpoint rules
 * (checkpoint.ts), and resumes after the page navigates.
 *
 * It lives at module level, so closing the Study panel or leaving the
 * Browser does not stop a run.
 *
 * With "Answer quizzes with AI" on (the default), a short quiz is answered as
 * in the Edge extension: the private collector prepares the preceding
 * lecture and its materials (context.ts), the student's Study connection
 * (local AI by default) answers from that text (pool.ts), and the page runner
 * fills in the answer and checks it once on the official page. Off, the run
 * pauses at each quiz for the student to answer it and resume.
 *
 * With "Save transcripts as you go" on (the default), each lecture is
 * collected and transcribed in the background while it plays (follow.ts), so
 * its text is usually ready when the quiz after it is reached.
 */

export type PageLesson = { label: string; index: number; complete: boolean };
export type PageInfo = {
  version: string;
  path: string;
  course: string | null;
  chapter: string | null;
  courseTitle?: string;
  materialOpen: boolean;
  items: PageLesson[];
  running: boolean;
};
type Event =
  | { type: "save"; id: string; record: unknown }
  | {
      type: "solve";
      id: string;
      quiz: unknown;
      pictures?: PictureSource[];
    }
  | { type: "progress"; record: unknown; running: boolean };
type Take =
  | { closed: true }
  | { lost: true }
  | { detached: true }
  | { path: string; running: boolean; events: Event[] };

export type DesktopStudyState = {
  /** The tab whose runner this controller talks to. */
  label?: string;
  page?: PageInfo;
  record?: RunRecord;
  /** The page runner is working (playing, waiting between actions…). */
  running: boolean;
  /** A run is owned by this controller, including across a navigation. */
  active: boolean;
  error: string;
  /** Save transcripts of finished lectures while the run plays. */
  transcripts: boolean;
  /** Answer short quizzes with AI; applies when a run starts or resumes. */
  quizzes: boolean;
};

const SESSION_PREFIX = "desktop-";
const session = SESSION_PREFIX + crypto.randomUUID();
/** How long a planned page may take before it is opened again. */
const RELOAD_MS = 60000;
/** How long a quiz waits for another collection or transcription to finish. */
const COLLECTOR_WAIT_MS = 120000;

const initial = (): DesktopStudyState => ({
  running: false,
  active: false,
  error: "",
  transcripts: true,
  quizzes: true,
});
let state = initial();
const listeners = new Set<() => void>();
export const follower = createFollower({
  task: (task, signal, progress) => desktopTask(task, signal, progress),
  busy: desktopTaskBusy,
  idle: collectorIdle,
});
export const useTranscriptFollower = () => useFollower(follower);
const patch = (update: Partial<DesktopStudyState>) => {
  state = { ...state, ...update };
  if (update.record) follower.observe(update.record, state.transcripts);
  listeners.forEach((l) => l());
};

/** Remembered on this device; the next completion uses the new choice. */
export async function setRunTranscripts(on: boolean) {
  patch({ transcripts: on });
  await updateSettings({ studyTranscripts: on });
  if (!on) await follower.stop();
}

/** Remembered on this device; the next start or resume uses the new choice. */
export async function setRunQuizzes(on: boolean) {
  patch({ quizzes: on });
  await updateSettings({ studyQuizzes: on });
}

export function useDesktopStudy() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
export const desktopStudyState = () => state;

// Inspect and the preceding run's final save can reach the bridge together.
let bridge: Promise<typeof import("@tauri-apps/api/core")> | undefined;
async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const { invoke } = await (bridge ??= import("@tauri-apps/api/core"));
  return invoke<T>(command, args);
}
const attach = (label: string) => invoke<PageInfo>("study_attach", { label });
const send = <T = unknown>(message: Record<string, unknown>) =>
  invoke<T>("study_send", { message });
const take = () => invoke<Take>("study_take");
const detach = () => invoke<void>("study_detach");

const tabId = (label: string) => {
  const id = Number(label.match(/^university-tab-(\d+)$/)?.[1]);
  if (!Number.isSafeInteger(id)) throw new Error("Study runs in tabs only.");
  return id;
};
const message = (e: unknown, fallback: string) =>
  typeof e === "string" ? e : e instanceof Error ? e.message : fallback;

/** A run left running by an earlier app session cannot still be driven. */
let recovered: Promise<void> | undefined;
export function recoverDesktopRuns() {
  recovered ??= getSettings()
    .then((s) =>
      patch({
        transcripts: s.studyTranscripts !== false,
        quizzes: s.studyQuizzes !== false,
      }),
    )
    .catch(() => {})
    .then(() => staleRuns());
  return recovered;
}
function staleRuns() {
  return db
    .transaction("rw", db.studyRuns, async () => {
      const stale = await db.studyRuns
        .filter(
          (r) =>
            r.session.startsWith(SESSION_PREFIX) &&
            r.session !== session &&
            ["running", "waiting"].includes(r.status),
        )
        .toArray();
      for (const r of stale) {
        r.status = "paused";
        r.checkpoint.resumeAt = 0;
        r.checkpoint.message =
          "自動学習の途中でZenrichが終了しました。続けるには「Resume saved run」を押してください。";
        r.updatedAt = Date.now();
        await db.studyRuns.put(r);
      }
    })
    .catch(() => {});
}

/** Read the tab's chapter for the Study panel. Never interrupts a run. */
export async function inspectTab(label: string) {
  if (state.active && state.label !== label)
    throw new Error(
      "Study is running in another tab. Pause it there before starting here.",
    );
  const page =
    state.label === label && state.active
      ? await send<PageInfo>({ type: "inspect" })
      : await attach(label);
  patch({ label, page, error: "" });
  return page;
}

/** The selected saved position for this course, else its latest run. */
async function savedRunFor(page: PageInfo) {
  if (!page.course) return undefined;
  const [runs, settings] = await Promise.all([
    db.studyRuns.where("plan.course").equals(page.course).toArray(),
    getSettings(),
  ]);
  const open = runs.filter((r) => r.status !== "done");
  return (
    open.find((r) => r.id === settings.studyRunId) ??
    open.sort((a, b) => b.updatedAt - a.updatedAt)[0]
  );
}

export async function selectTab(label: string) {
  await recoverDesktopRuns();
  const page = await inspectTab(label);
  if (!state.active) patch({ record: await savedRunFor(page) });
  return page;
}

export async function startDesktopRun(
  label: string,
  options: { scope: "chapter" | "course"; start: number },
) {
  if (state.active) throw new Error("A Study run is already active.");
  await recoverDesktopRuns();
  await attach(label);
  await idle();
  const page = await send<PageInfo>({ type: "prepare" });
  patch({ label, page });
  if (!page.chapter || !page.course) throw new Error("Open a chapter first.");
  if (!page.items.length)
    throw new Error("Wait for the material list, then refresh it.");
  const plan = runPlanSchema.parse({
    course: page.course,
    ...(page.courseTitle ? { courseTitle: page.courseTitle } : {}),
    chapters: [],
    originChapter: page.chapter,
    start: options.start,
    scope: options.scope,
    quizzes: state.quizzes,
  });
  const record = await claim(newRun(plan), label);
  await updateSettings({ studyRunId: record.id });
  await begin(label, record, false);
}

export async function resumeDesktopRun(label: string, runId: string) {
  if (state.active) throw new Error("A Study run is already active.");
  await recoverDesktopRuns();
  const page = await attach(label);
  patch({ label, page });
  await idle();
  const saved = await db.studyRuns.get(runId);
  if (!saved || saved.status === "done")
    throw new Error("No unfinished run found.");
  if (saved.plan.course !== page.course)
    throw new Error("Open the saved course in this tab to resume.");
  // The current choice applies from here on (see setRunQuizzes).
  saved.plan.quizzes = state.quizzes;
  const record = await claim(saved, label);
  await updateSettings({ studyRunId: record.id });
  await begin(label, record, true);
}

/**
 * A background transcript pass for this course yields to Study: it stops
 * with its finished work saved and continues after the next completion.
 */
async function claim(record: RunRecord, label: string) {
  try {
    return await claimRun(record, session, tabId(label));
  } catch (e) {
    const course = record.plan.course.split("/").pop();
    if (!follower.state().running || follower.state().course !== course)
      throw e;
    await follower.stop(course);
    return claimRun(record, session, tabId(label));
  }
}

/** One poll loop at a time, so checkpoints are saved in order. */
let generation = 0;

/**
 * A paused runner finishes its last save before it is idle; the previous
 * loop still answers it. Start or resume only once the page runner is idle.
 */
async function idle() {
  const deadline = Date.now() + 10000;
  const changes = changeSignal();
  listeners.add(changes.notify);
  try {
    while ((await send<PageInfo>({ type: "inspect" })).running) {
      if (Date.now() >= deadline)
        throw new Error("Study is still finishing in this page. Try again.");
      await changes.wait(deadline - Date.now());
    }
  } finally {
    listeners.delete(changes.notify);
  }
}

async function begin(label: string, record: RunRecord, reconcile: boolean) {
  const mine = ++generation;
  patch({ label, record, active: true, running: true, error: "" });
  try {
    await send({ type: "start", record: pageRecord(record), reconcile });
  } catch (e) {
    await cancel(message(e, "Could not start Study in this page."));
    throw e;
  }
  void loop(label, record.id, mine);
}

/** Pause or stop the active run; the saved position is kept. */
export async function haltDesktopRun(stopped: boolean) {
  await cancel(
    stopped
      ? "停止しました。続きの位置は保存してあります。"
      : "一時停止しました。続けるには「Resume saved run」を押してください。",
    stopped,
  );
}

/** Stop a saved run; an active one is stopped in its page first. */
export async function stopSavedRun(runId: string) {
  if (state.active && state.record?.id === runId) return haltDesktopRun(true);
  const record = await db.transaction("rw", db.studyRuns, async () => {
    const r = await db.studyRuns.get(runId);
    if (!r) throw new Error("Saved Study run not found.");
    if (r.status === "done") return r;
    r.status = "stopped";
    r.checkpoint.resumeAt = 0;
    r.checkpoint.message = "停止しました。続きの位置は保存してあります。";
    r.updatedAt = Date.now();
    await db.studyRuns.put(r);
    return r;
  });
  patch({ record });
}

async function cancel(reason: string, stopped = false) {
  const id = state.record?.id;
  solving?.abort();
  patch({ active: false });
  await send({ type: "pause", reason, stopped }).catch(() => {});
  if (!id) return;
  const record = await db.transaction("rw", db.studyRuns, async () => {
    const r = await db.studyRuns.get(id);
    if (!r || r.status === "done" || (r.status === "stopped" && !stopped))
      return r;
    r.status = stopped ? "stopped" : "paused";
    r.checkpoint.resumeAt = 0;
    r.checkpoint.message = reason;
    r.updatedAt = Date.now();
    await db.studyRuns.put(r);
    return r;
  });
  patch({ record, error: "" });
}

async function save(raw: unknown, label: string, runId: string) {
  const next = runRecordSchema.parse(raw);
  if (next.id !== runId) throw new Error("Run mismatch.");
  const { old, record } = await db.transaction("rw", db.studyRuns, async () => {
    const old = await db.studyRuns.get(runId);
    if (!old) throw new Error("Checkpoint missing.");
    if (
      next.plan.course !== old.plan.course ||
      next.session !== session ||
      old.session !== session ||
      next.tabId !== tabId(label)
    )
      throw new Error("Run ownership mismatch.");
    mergeCheckpoint(old, next);
    await db.studyRuns.put(next);
    return { old, record: next };
  });
  patch({ record });
  await keepQuiz(old, record);
  return pageRecord(record);
}

/** Only for the export: a test that cannot be kept must not stop the run. */
async function keepQuiz(old: RunRecord, next: RunRecord) {
  const url = next.checkpoint.materialUrl || old.checkpoint.materialUrl;
  if (!url) return;
  try {
    await db.transaction("rw", db.quizLogs, async () => {
      const log = logQuiz(old, next, await db.quizLogs.get(url));
      if (log) await db.quizLogs.put(log);
    });
  } catch {}
}

/**
 * What the player is doing now. The page reports it twice a second without
 * saving it, so it only replaces the text shown for the same playing video.
 */
function live(raw: unknown): Partial<DesktopStudyState> {
  const shown = state.record;
  const seen = runRecordSchema.safeParse(raw).data;
  if (
    !state.active ||
    shown?.status !== "running" ||
    shown.checkpoint.phase !== "playing" ||
    seen?.id !== shown.id ||
    seen.checkpoint.phase !== "playing" ||
    seen.checkpoint.materialUrl !== shown.checkpoint.materialUrl
  )
    return {};
  const { message } = seen.checkpoint;
  return { record: { ...shown, checkpoint: { ...shown.checkpoint, message } } };
}

const NOT_OPENING =
  "ZEN Studyのページが開かないため、1分ごとに開き直しています。開けば続きから進みます。インターネットの接続を確かめてください。";
const planned = (record?: RunRecord) =>
  record?.status === "running" &&
  ["discovering", "navigating"].includes(record.checkpoint.phase);

/** Have the page runner open its planned page again. */
async function openAgain(runId: string) {
  const record = await aiState(runId, { message: NOT_OPENING });
  await send({ type: "start", record: pageRecord(record), reconcile: false });
}

async function loop(label: string, runId: string, mine: number) {
  let runnerRunning = true;
  let idleSince = 0;
  // Keep answering the runner's last saves after a pause or stop.
  while (state.active || runnerRunning) {
    if (
      mine !== generation ||
      state.label !== label ||
      state.record?.id !== runId
    )
      return;
    let result: Take;
    try {
      result = await take();
    } catch {
      result = { lost: true };
    }
    if ("detached" in result) return;
    if ("closed" in result) {
      if (state.active)
        await cancel(
          "ZEN Studyのタブが閉じられたため、止めました。コースを開いて「Resume saved run」を押してください。",
        );
      return;
    }
    if ("lost" in result) {
      runnerRunning = false;
      if (state.active && !(await reattach(label, runId))) return;
      continue;
    }
    runnerRunning = result.running;
    for (const event of result.events) {
      if (event.type === "progress") {
        patch({ running: event.running, ...live(event.record) });
        continue;
      }
      if (event.type === "solve") {
        // Answering takes minutes; keep polling the page meanwhile.
        solve(event.id, event.quiz, event.pictures, runId);
        continue;
      }
      let reply: Record<string, unknown>;
      try {
        reply = { data: await save(event.record, label, runId) };
      } catch (e) {
        reply = { error: message(e, "Invalid request.").slice(0, 1000) };
      }
      await send({ type: "reply", id: event.id, ...reply }).catch(() => {});
    }
    if (!runnerRunning) patch({ running: false });
    // A run that ended in the page is no longer active here.
    const saved = await db.studyRuns.get(runId);
    if (
      state.active &&
      !runnerRunning &&
      saved &&
      !["running", "waiting"].includes(saved.status)
    ) {
      solving?.abort();
      patch({ active: false, record: saved });
    }
    // Without a connection the engine keeps the old page: its runner has
    // ended and no new page ever loads.
    if (!state.active || runnerRunning || !planned(saved)) idleSince = 0;
    else if (!idleSince) idleSince = Date.now();
    else if (Date.now() - idleSince >= RELOAD_MS) {
      idleSince = 0;
      await openAgain(runId).catch(() => {});
    }
  }
  if (state.record?.id === runId) patch({ running: false });
}

/** The AI work for the active run's current quiz. */
let solving: AbortController | undefined;
let solvingProfiles: string[] = [];
// A deleted or replaced key stops the request that uses it, as in Edge.
credentials.onInvalidate((id) => {
  if (solving && solvingProfiles.includes(id))
    void cancel(
      "AIのキーが変わったため、止めました。Settingsで入力してから「Resume saved run」を押してください。",
    );
});

/** Save AI progress on the run; it refuses once the run is paused. */
async function aiState(runId: string, update: AiState) {
  const record = await db.transaction("rw", db.studyRuns, async () => {
    const r = await db.studyRuns.get(runId);
    if (!r) throw new Error("Run paused.");
    const next = applyAiState(r, update);
    await db.studyRuns.put(next);
    return next;
  });
  if (state.record?.id === runId) patch({ record });
  return record;
}

/** Answer the runner's quiz request; a pause or stop ends it silently. */
function solve(
  id: string,
  quiz: unknown,
  pictures: PictureSource[] | undefined,
  runId: string,
) {
  solving?.abort();
  const control = new AbortController();
  solving = control;
  void (async () => {
    let reply: Record<string, unknown>;
    try {
      reply = {
        data: await answerQuiz(quiz, pictures ?? [], runId, control.signal),
      };
    } catch (e) {
      // Pause and Stop already ended the runner's request.
      if (control.signal.aborted) return;
      const reason = message(e, "Study could not answer this quiz.");
      await aiState(runId, { contextError: reason, message: reason }).catch(
        () => {},
      );
      reply = { error: reason.slice(0, 1000) };
    } finally {
      if (solving === control) {
        solving = undefined;
        solvingProfiles = [];
      }
    }
    await send({ type: "reply", id, ...reply }).catch(() => {});
  })();
}

async function answerQuiz(
  raw: unknown,
  pictures: PictureSource[],
  runId: string,
  signal: AbortSignal,
): Promise<Solution> {
  const quiz = quizSchema.parse(raw);
  const record = await db.studyRuns.get(runId);
  if (!record || record.status !== "running") throw new Error("Run paused.");
  const solution = await answerOrFallback(quiz, signal, async (seen) => {
    const settings = await getSettings();
    if (!isLocalProvider(settings.provider)) await credentials.restore();
    signal.throwIfAborted();
    const profiles = studyProfiles(settings);
    checkStudyProfiles(profiles);
    // Say so before the lecture is collected and transcribed for nothing.
    if (isLocalProvider(settings.provider)) {
      const { localStatus } = await import("../ai/local");
      const local = await localStatus();
      // Without the optional download the quiz is answered without seeing.
      if (!local.vision) pictures = [];
      if (local.state !== "ready")
        throw new Error(
          "このパソコンのAIがまだ準備できていません。「Settings → AI and transcription」でダウンロードするか、「Answer quizzes with AI」をオフにして「Resume saved run」を押してください。",
        );
    }
    solvingProfiles = profiles
      .filter((p) => !isLocalProvider(p.provider))
      .map((p) => p.id);
    await aiState(runId, {
      context: {
        status: "preparing",
        sources: [],
        fingerprint: "",
        prompt: "",
      },
      message: "Preparing the preceding lecture…",
    });
    await prepareLecture(record, quiz, pictures, signal);
    const ready = await db.studyRuns.get(runId);
    if (!ready) throw new Error("Run paused.");
    const fitted = await preparedQuizNotes(
      ready.checkpoint.context,
      quiz,
      profiles.map((p) => p.provider.contextChars),
    );
    seen.notes = fitted.notes;
    signal.throwIfAborted();
    await aiState(runId, {
      message: fitted.excerpted
        ? "The lecture exceeds the connection's budget. Solving with its most related passages…"
        : "Lecture and materials ready. Solving with the complete source text…",
    });
    const answer = await solveWithPool(
      profiles,
      quiz,
      ready,
      fitted.notes,
      signal,
      (s) => aiState(runId, s),
      {
        noWait: !waitsForCooldown(quiz),
        pictures: ready.checkpoint.context?.pictures,
      },
    );
    return noteExcerpts(answer, fitted);
  });
  signal.throwIfAborted();
  if (solution.basis === "guess")
    await aiState(runId, { message: solution.explanation }).catch(() => {});
  return solution;
}

/**
 * The private collector reads the preceding lecture from Study (reusing
 * finished text) and saves the request text on the run. It takes priority
 * over a background transcript pass, as starting a run does.
 */
async function prepareLecture(
  record: RunRecord,
  quiz: unknown,
  pictures: PictureSource[],
  signal: AbortSignal,
) {
  let last = "";
  const progress = (text: string) => {
    if (!text || text === last) return;
    last = text;
    void aiState(record.id, { message: text }).catch(() => {});
  };
  // The lecture's transcript was started while it played: let it finish.
  if (!(await follower.settle(record.id, signal, progress)))
    await follower.stop(record.plan.course.split("/").pop());
  const deadline = Date.now() + COLLECTOR_WAIT_MS;
  while (desktopTaskBusy()) {
    if (
      Date.now() >= deadline ||
      !(await collectorIdle(signal, deadline - Date.now()))
    )
      throw new Error(
        "別の教材の取得か文字起こしが終わっていません。終わってから「Resume saved run」を押してください。",
      );
    signal.throwIfAborted();
  }
  await desktopTask(
    {
      kind: "quizContext",
      run: record.id,
      quiz,
      ...(pictures.length ? { pictures } : {}),
    },
    signal,
    progress,
  );
}

/**
 * The tab's document changed. During a planned navigation (discovering or
 * opening a chapter) the runner is attached again at its target and resumes
 * from the checkpoint; any other change pauses the run, as in the extension.
 * A page that does not come is opened again for as long as the run is active.
 */
async function reattach(label: string, runId: string) {
  const record = await db.studyRuns.get(runId);
  if (!record || !planned(record)) {
    await cancel(
      "ZEN Studyのページが再読み込みされたか切り替わったため、止めました。続けるには「Resume saved run」を押してください。",
    );
    return false;
  }
  let deadline = Date.now() + RELOAD_MS;
  const current = () =>
    state.active && state.record?.id === runId && state.label === label;
  const changes = await desktopChanges("study-page-loaded", label);
  try {
    while (current()) {
      const late = Date.now() >= deadline;
      if (late) deadline = Date.now() + RELOAD_MS;
      const tab = (await browserViews().catch(() => undefined))?.tabs.find(
        (t) => t.label === label,
      );
      if (!tab) {
        await cancel(
          "ZEN Studyのタブが閉じられたため、止めました。コースを開いて「Resume saved run」を押してください。",
        );
        return false;
      }
      if (!tab.loading) {
        const page = await attach(label).catch(() => undefined);
        if (!current()) return false;
        if (page && arrivedAt(record.checkpoint.target, page.path)) {
          patch({ page });
          const started = await send({
            type: "start",
            record: pageRecord(record),
            reconcile: false,
          }).then(
            () => true,
            () => false,
          );
          // The page changed once more in between: wait for the new one.
          if (started) return true;
          await changes.wait();
          continue;
        }
        if (page && coursePath(page.path) !== record.plan.course) {
          await cancel(
            "別のコースに移動したため、止めました。元のコースを開いて「Resume saved run」を押してください。",
          );
          return false;
        }
        if (page && late) {
          // Another page of the course came instead: go on to the planned one.
          patch({ page });
          const started = await openAgain(runId).then(
            () => true,
            () => false,
          );
          if (started) return true;
        }
      }
      if (late) {
        // Never reload a sign-in page: the student may be typing there.
        const study = !tab.address || siteOf(tab.address) === "study";
        await aiState(runId, {
          message: study
            ? NOT_OPENING
            : "ZEN Studyのログインを待っています。ログインして元のコースが開けば、続きから進みます。",
        }).catch(() => {});
        if (study) await browserAction(label, "reload").catch(() => {});
      }
      await changes.wait();
    }
  } finally {
    changes.stop?.();
  }
  return false;
}

/** For tests: forget the tab without touching the saved run. */
export async function resetDesktopStudy() {
  state = initial();
  follower.reset();
  recovered = undefined;
  listeners.forEach((l) => l());
  await detach().catch(() => {});
}
