import {
  alreadyWrong,
  chosenOptions,
  fallbackSolution,
  guessable,
  nextSolution,
  validateSolution,
  type Quiz,
  type Solution,
} from "../src/ai/study";
import type { PictureSource } from "../src/ai/pictures";
import {
  MAX_MATERIALS,
  MAX_QUIZ_RETRIES,
  arrivedAt,
  coursePath,
  type RunRecord,
} from "../src/study/model";
import {
  StudyDOM,
  chapterPath,
  differentMaterial,
  lessons,
  lessonUnlocked,
  type LessonPlan,
  type Observation,
} from "./study-dom";

export async function questionHash(quiz: Quiz) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(quiz)),
  );
  return [...new Uint8Array(bytes)]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
}
type Save = (record: RunRecord) => Promise<RunRecord>;
/** A clock that stands still this long, with data loaded, gets one nudge. */
const STILL_MS = 5000;
/** Nudges before a loaded video that does not move counts as stuck. */
const NUDGES = 3;
/** How long a player may refuse to start. */
const REFUSED_MS = 30000;
/** How long a player may wait for data. */
const LOADING_MS = 60000;
/** A pause the student did not make is undone after these waits, in turn. */
const HALT_WAITS_MS = [2000, 5000, 15000, 30000, 60000];
/** Playback this long after such a pause starts the waits over. */
const HELD_MS = 10000;
/** A pause this soon after a click or key on the page is the student's. */
const STUDENT_MS = 2000;
/**
 * A calm pace for what the run does on the page (owner, 2026-12-30: without
 * any wait it was too fast). The page also gets time to finish its own work,
 * such as saving that a lecture was watched, before the next click.
 */
const PACE_MS = {
  /** Before opening, closing or leaving a material or a page. */
  move: 3000,
  /** From a question being shown to choosing its answer; AI time counts. */
  read: 5000,
  /** From choosing the answer to checking it. */
  check: 3000,
};
/** Waits before the chapter is opened again, for each stall in a row. */
const STALL_WAITS_MS = [0, 15000, 60000, 120000, 300000];
/** Tries where opening the page again may not help, or replays a video. */
const STALL_TRIES = 2;
/**
 * A limit on waiting for the page. Time asleep, or throttled in a covered
 * window, is not time the page had to load: one long gap counts as 5 seconds.
 */
function patience(ms: number) {
  const began = Date.now();
  let last = began,
    used = 0;
  return {
    spent() {
      const now = Date.now();
      used += Math.min(Math.max(now - last, 0), 5000);
      last = now;
      return used >= ms;
    },
    /** Seconds counted, and seconds on the clock. */
    told: () =>
      `${Math.round(used / 1000)}/${Math.round((Date.now() - began) / 1000)}秒`,
  };
}
/**
 * The page did not get where the run needs it. Unlike other errors this is
 * nobody's decision to make: the run opens the chapter again and goes on.
 * `message` is a clause that ends in 「ため、」. With `tries`, the run pauses
 * after that many in a row.
 */
class Stalled extends Error {
  constructor(
    message: string,
    readonly seen = "",
    readonly tries = Infinity,
  ) {
    super(message);
  }
}
const clock = (time: number) => {
  const seconds = Math.floor(time);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};
const STUDENT_PAUSED =
  "ページの操作で動画が一時停止されたため、自動学習も止めました。続けるには「Resume saved run」を押してください。";
const QUIZ_NOT_PASSED =
  "確認テストが不合格のままです。ページで解き直してから「Resume saved run」を押すか、AIで答える設定をオンにして再開してください。";
const QUIZ_REACHED =
  "確認テストに着きました。ページで答えてから「Resume saved run」を押すか、AIで答える設定をオンにして再開してください。";
export class CourseRunner {
  private abort?: AbortController;
  private video?: HTMLVideoElement;
  record?: RunRecord;
  running = false;
  constructor(
    readonly dom: StudyDOM,
    readonly solve: (
      quiz: Quiz,
      record: RunRecord,
      signal: AbortSignal,
      pictures: PictureSource[],
    ) => Promise<Solution>,
    readonly save: Save,
    readonly update: (record: RunRecord, running: boolean) => void,
  ) {}
  pause(
    message = "一時停止しました。続けるには「Resume saved run」を押してください。",
    stopped = false,
  ) {
    this.abort?.abort();
    this.video?.pause();
    this.video = undefined;
    if (this.record) {
      this.record.status = stopped ? "stopped" : "paused";
      this.record.checkpoint.message = message;
      this.record.checkpoint.resumeAt = 0;
      this.update(this.record, false);
    }
  }
  private async persist(message?: string) {
    const record = this.record!;
    if (message) record.checkpoint.message = message;
    record.updatedAt = Date.now();
    const stored = await this.save(structuredClone(record));
    record.checkpoint.attempts = Math.max(
      record.checkpoint.attempts,
      stored.checkpoint.attempts,
    );
    // Retry state belongs to the AI controller, never overwrite it with a stale DOM snapshot.
    record.checkpoint.retries = stored.checkpoint.retries;
    record.checkpoint.context = stored.checkpoint.context;
    this.update(record, this.running);
  }
  /**
   * Play the open video to its end at normal speed. Returns why it could not
   * be played, or nothing once it ended. A player can say it is playing while
   * its clock stands still (WebKit, when play follows the page's own first
   * seek), so only a clock that keeps moving counts as playing. The browser
   * and the system pause players too (another app's sound, a changed audio
   * device, a covered window), and Study may rebuild its player. Only a pause
   * right after the student's own click or key ends the run (owner, 2026-12-25).
   */
  private async play(
    first: HTMLVideoElement,
    observe: () => Observation,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    let video = first,
      started = false,
      accepted = false,
      pending = false,
      request = 0,
      asked = 0,
      time = 0,
      moves = 0,
      nudges = 0,
      waited = 0,
      still = 0,
      last = Date.now(),
      halts = 0,
      held = 0,
      resumeAt = 0,
      input = -Infinity,
      wasPlaying = false,
      ignore = () => {};
    let announced = false;
    const path = this.dom.doc.location.pathname;
    const tell = (message: string) => {
      this.record!.checkpoint.message = message;
      this.update(this.record!, true);
    };
    const ask = () => {
      const mine = ++request;
      pending = true;
      accepted = false;
      asked = Date.now();
      const settle = (ok: boolean) => {
        if (mine !== request) return;
        pending = false;
        accepted = ok;
      };
      video.play().then(
        () => settle(true),
        () => settle(false),
      );
      wasPlaying = !video.paused;
    };
    const begin = (next: HTMLVideoElement) => {
      this.video = video = next;
      time = video.currentTime;
      moves = nudges = waited = still = held = resumeAt = 0;
      ignore();
      ignore = this.dom.onStudentInput(next, () => (input = Date.now()));
      ask();
    };
    try {
      begin(first);
      for (;;) {
        await this.dom.changed(signal, video);
        // Time asleep or throttled in the background is not time spent stuck.
        const since = last,
          passed = Math.min(Date.now() - last, 2000);
        waited += passed;
        last = Date.now();
        const current = observe();
        if (current.kind !== "video" || current.video !== video) {
          // Study may still be building its player, or build it again.
          if (
            !["video", "loading"].includes(current.kind) ||
            this.dom.doc.location.pathname !== path
          )
            throw new Error(
              "再生中に動画のページが切り替わったため、止めました。続けるには「Resume saved run」を押してください。",
            );
          if (current.kind === "video") {
            if (++halts <= HALT_WAITS_MS.length) begin(current.video);
            else
              return `動画のプレーヤーが${clock(time)}付近で何度も作り直されました。`;
          } else if (waited >= LOADING_MS)
            return "動画を読み込めませんでした。";
          else if (video.ended || video.error) await this.dom.changed(signal);
          continue;
        }
        if (video.ended) return;
        if (video.error)
          return started
            ? `動画が${clock(time)}付近でエラーになりました。`
            : "動画がエラーになり、再生を始められませんでした。";
        // One change can be a seek; two in a row are playback.
        moves = video.currentTime === time ? 0 : moves + 1;
        time = video.currentTime;
        if (moves > 1) {
          started = accepted = true;
          pending = false;
          request++;
          nudges = waited = still = resumeAt = 0;
          held += passed;
          if (held >= HELD_MS) halts = 0;
          // The saved text must be true for the whole video: other views, and
          // a later start of the app, show it without the live clock.
          if (!announced) {
            announced = true;
            await this.persist("Playing the video at normal speed.");
          }
          tell(`Playing the video at normal speed · ${clock(time)}`);
        }
        const stopped = wasPlaying && video.paused;
        wasPlaying = !video.paused;
        if (video.paused) {
          // Also while the player was still loading or starting again.
          if (stopped && input >= since - STUDENT_MS)
            throw new Error(STUDENT_PAUSED);
          if (accepted) {
            if (halts >= HALT_WAITS_MS.length)
              return `動画が${clock(time)}付近で何度も一時停止されました。`;
            accepted = false;
            held = 0;
            resumeAt = Date.now() + HALT_WAITS_MS[halts++];
            tell(
              `The video was paused at ${clock(time)}, not by you. Playing it again shortly…`,
            );
          }
          if (resumeAt) {
            waited = 0;
            if (Date.now() < resumeAt) continue;
            resumeAt = 0;
            ask();
            continue;
          }
          if (waited >= REFUSED_MS) return "動画の再生を始められませんでした。";
          if (!pending && Date.now() - asked >= 2000) ask();
          continue;
        }
        // HAVE_FUTURE_DATA: below it the player is still loading.
        if (video.readyState < 3) {
          still = 0;
          tell(
            started
              ? `The video is loading at ${clock(time)}…`
              : "Loading the video…",
          );
          if (waited >= LOADING_MS)
            return started
              ? `動画の読み込みが${clock(time)}付近で止まりました。`
              : "動画を読み込めませんでした。";
          continue;
        }
        still += passed;
        if (still < STILL_MS) continue;
        still = 0;
        if (nudges >= NUDGES)
          return started
            ? `動画が${clock(time)}付近で動かなくなりました。`
            : "再生中の表示のまま、動画が動きませんでした。";
        nudges++;
        tell(
          started
            ? `The video stopped moving at ${clock(time)}. Starting it again…`
            : "The video has not started moving. Trying again…",
        );
        if (nudges === 1) video.pause();
        else {
          // A tenth of a second, as Study's own player seeks when it opens.
          video.currentTime = time + 0.1;
          time = video.currentTime;
        }
        ask();
      }
    } finally {
      ignore();
    }
  }
  async run(input: RunRecord, reconcile = false) {
    if (this.running) return;
    this.record = structuredClone(input);
    const r = this.record,
      c = r.checkpoint;
    const control = new AbortController();
    this.abort = control;
    const signal = control.signal;
    this.running = true;
    r.status = "running";
    const guard = () => {
      if (signal.aborted) throw new Error("Paused.");
      if (coursePath(this.dom.doc.location.pathname) !== r.plan.course)
        throw new Error(
          "別のコースに移動したため、止めました。元のコースを開いて「Resume saved run」を押してください。",
        );
    };
    const plan = (): LessonPlan => ({
      chapter: c.chapter,
      labels: c.labels,
      start: c.index,
    });
    const observe = () => {
      guard();
      const o = this.dom.observe(plan());
      if (o.kind === "blocked") throw new Error(o.reason);
      return o;
    };
    const until = async (ready: (s: Observation) => boolean, ms = 60000) => {
      const deadline = patience(ms);
      let reason: string | undefined, seen: string;
      for (;;) {
        const o = observe();
        if (ready(o)) return o;
        reason = o.kind === "loading" ? o.reason : undefined;
        seen = o.kind;
        if (deadline.spent()) break;
        await this.dom.changed(signal);
      }
      if (reason) throw new Error(reason);
      // Shown while the run recovers, so that a screenshot tells the cause.
      throw new Stalled(
        "ZEN Studyの次の画面が表示されないため、",
        `${c.phase}・${seen}${this.dom.doc.hidden ? "・hidden" : ""}・${deadline.told()}`,
      );
    };
    /** Wait before an action. What it acts on is read after this. */
    const pace = async (step: keyof typeof PACE_MS, since = Date.now()) => {
      while (Date.now() - since < PACE_MS[step]) {
        guard();
        await this.dom.changed(signal);
      }
      guard();
    };
    // The quiz re-renders while Study saves a selection; read it once settled.
    const settled = () => until((s) => s.kind !== "loading", 30000);
    const failed = (url: string) =>
      !!url && c.notices.some((n) => n.failed && n.url === url);
    /** The student passed it since: it no longer needs their review. */
    const redone = (url: string) => {
      if (failed(url)) c.notices = c.notices.filter((n) => n.url !== url);
    };
    // A quiz that stays wrong is recorded for the student and the run goes on
    // (lead, 2026-12-23; owner, 2026-12-25 for answers the AI gave). It is
    // never submitted again.
    const passOver = async (url: string, why = "") => {
      if (!failed(url)) {
        const notice = c.notices.find((n) => n.url === url) ?? {
          title: (c.quiz?.title || c.labels[c.index] || "Quiz").slice(0, 500),
          basis: c.answer?.basis ?? ("confident" as const),
          detail: c.answer?.explanation ?? "",
          url,
          failed: true,
        };
        c.notices = [
          ...c.notices.filter((n) => n !== notice),
          {
            ...notice,
            detail: `${notice.detail} ${why}`.trim().slice(0, 1000),
            failed: true,
          },
        ].slice(-MAX_MATERIALS);
      }
      c.phase = "advancing";
      await this.persist(
        "The quiz was not passed. Recorded for your review; continuing without another submission.",
      );
    };
    const tried = () =>
      `${c.wrong?.answers.length}通りの答えを試しましたが、合格しませんでした。`;
    /**
     * Study's result is not a pass. Remember the wrong answer, then open the
     * quiz again through Study's own control and let the main loop answer it
     * differently. When Study offers no other try, or the tries are used up,
     * the quiz is recorded and the run goes on.
     */
    const retry = async (url: string) => {
      if (failed(url)) return passOver(url);
      if (c.wrong?.url !== url) c.wrong = { url, answers: [] };
      const { quiz, answer } = c;
      if (quiz && answer) {
        // Only single-choice quizzes have a different answer to pick.
        if (!quiz.questions.every(guessable))
          return passOver(
            url,
            "記述式や複数選択の問題は、自動では解き直しません。",
          );
        c.wrong.answers.push(chosenOptions(quiz, answer));
        // Saved before anything else, so no resume can repeat this answer.
        c.answer = null;
        c.phase = "ready";
        await this.persist();
      }
      if (
        c.wrong.answers.length > MAX_QUIZ_RETRIES ||
        (quiz && c.wrong.answers.length && !nextSolution(quiz, c.wrong.answers))
      )
        return passOver(url, tried());
      const reopened = async () => {
        const end = patience(30000);
        while (!end.spent()) {
          const o = observe();
          if (o.kind === "quiz" && this.dom.doc.location.pathname === url)
            return true;
          await this.dom.changed(signal);
        }
        return false;
      };
      await this.persist(
        `Not passed. Trying another answer (retry ${Math.max(1, c.wrong.answers.length)} of ${MAX_QUIZ_RETRIES})…`,
      );
      await pace("move");
      const button = this.dom.retryButton();
      if (button) {
        this.dom.submit(button);
        if (await reopened()) return;
      } else {
        // Without a known control, opening the quiz again may offer it.
        this.dom.close();
        await until((o) => o.kind === "list", 30000);
        await pace("move");
        this.dom.open(plan(), c.index);
        const o = await until(
          (s) => !["list", "loading"].includes(s.kind),
          30000,
        );
        if (o.kind === "quiz") return;
      }
      const offered = this.dom
        .resultControls()
        .map((el) => el.innerText.trim())
        .filter(Boolean)
        .join(" / ");
      await passOver(
        url,
        `ZEN Studyで問題をもう一度開けませんでした${offered ? `（表示されたボタン: ${offered.slice(0, 300)}）` : ""}。`,
      );
    };
    /**
     * Open the chapter again and go on from Study's own list, as an explicit
     * resume does: finished materials stay finished, and a submission is only
     * looked up, never repeated. False once its tries are used up.
     */
    const recover = async (stall: Stalled) => {
      const phase = (c.reconciling && c.reconcilePhase) || c.phase;
      const tries = phase === "submitting" ? STALL_TRIES : stall.tries;
      if (c.stalls >= tries) return false;
      guard();
      const wait =
        STALL_WAITS_MS[Math.min(c.stalls, STALL_WAITS_MS.length - 1)];
      c.stalls++;
      let target = c.chapter;
      if (!r.plan.chapters.length) target = r.plan.course;
      else if (c.phase === "navigating" && c.target) target = c.target;
      else if (!c.reconciling) {
        c.reconciling = true;
        c.reconcilePhase = c.phase;
      }
      const when = !wait
        ? "ページを開き直して"
        : `${wait < 60000 ? `${wait / 1000}秒` : `${wait / 60000}分`}後にページを開き直して（${c.stalls}回目）`;
      c.target = target;
      c.phase = target === r.plan.course ? "discovering" : "navigating";
      await this.persist(
        `${stall.message}${when}続きから進めます。操作は要りません。${stall.seen ? `［${stall.seen}］` : ""}`,
      );
      for (const end = Date.now() + wait; Date.now() < end;) {
        guard();
        await this.dom.changed(signal);
      }
      guard();
      this.dom.navigate(target);
      return true;
    };
    const navigate = async (
      target: string,
      phase: "discovering" | "navigating",
      message?: string,
    ) => {
      c.target = target;
      c.phase = phase;
      await this.persist(message ?? "Opening the saved course page…");
      await pace("move");
      this.dom.navigate(target);
    };
    try {
      guard();
      // The student's own Resume may reload a stuck video's page once more.
      if (reconcile) {
        c.reloaded = "";
        c.stalls = 0;
      }
      // An explicit resume reconciles the saved chapter against Study's visible
      // list. Persist the original phase before navigating so an interrupted
      // quiz submission can only ever be inspected, never sent again.
      if (reconcile && !c.reconciling && c.phase !== "discovering") {
        c.reconciling = true;
        c.reconcilePhase = c.phase === "navigating" ? "ready" : c.phase;
        await this.persist(
          "Checking Study's current progress before resuming…",
        );
      }
      if (!r.plan.chapters.length) {
        if (r.plan.scope === "chapter")
          r.plan.chapters = [
            { path: r.plan.originChapter, title: "Current chapter" },
          ];
        else {
          if (this.dom.doc.location.pathname !== r.plan.course) {
            await navigate(r.plan.course, "discovering");
            return;
          }
          const end = patience(30000);
          while (!this.dom.courseChapters().length && !end.spent()) {
            guard();
            await this.dom.changed(signal);
          }
          r.plan.chapters = this.dom.courseChapters();
          if (!r.plan.chapters.length)
            throw new Stalled("コースの章の一覧が表示されないため、");
          if (!r.plan.chapters.some((x) => x.path === r.plan.originChapter))
            throw new Error(
              "コースの一覧にこの章が見つからないため、止めました。章のページを開き直して「Resume saved run」を押してください。",
            );
          c.chapter = r.plan.originChapter;
          c.target = c.chapter;
          c.phase = "navigating";
          await navigate(c.chapter, "navigating");
          return;
        }
      }
      const closeOpen = async () => {
        await pace("move");
        this.dom.close();
        const end = patience(30000);
        while (this.dom.scope() && !end.spent()) {
          guard();
          await this.dom.changed(signal);
        }
        if (this.dom.scope()) throw new Stalled("教材の画面が閉じないため、");
      };
      /** Have Study show titles and 視聴済み in the list beside a material. */
      const unfold = async () => {
        const button = this.dom.foldedBy();
        if (!button) return;
        this.dom.submit(button);
        const end = patience(10000);
        while (this.dom.foldedBy()) {
          if (end.spent()) throw new Stalled("教材の一覧が表示されないため、");
          guard();
          await this.dom.changed(signal);
        }
      };
      /** The page is at the saved material's own address. */
      const atSaved = () =>
        !!c.materialUrl &&
        this.dom.doc.location.pathname === c.materialUrl &&
        chapterPath(c.materialUrl) === c.chapter;
      // A material's page that was just loaded shows its player a moment
      // later. If it never does, the chapter's list opens it instead.
      if (
        (c.reconciling || (c.reloaded && c.reloaded === c.target)) &&
        atSaved() &&
        !this.dom.scope()
      ) {
        const end = patience(30000);
        while (!this.dom.scope() && !end.spent()) {
          guard();
          await this.dom.changed(signal);
        }
        if (!this.dom.scope()) {
          await navigate(c.chapter, "navigating");
          return;
        }
      }
      // A user may have opened another material while the run was paused.
      // Close it through Study's visible control before reading the list or
      // returning to the checkpoint. The saved material itself stays open:
      // Study's list is readable beside it, so the run goes on in place.
      if (
        c.reconciling &&
        this.dom.scope() &&
        !atSaved() &&
        chapterPath(this.dom.doc.location.pathname) === c.chapter
      ) {
        await this.persist(
          "Closing the open material to check Study progress…",
        );
        await closeOpen();
      }
      if (c.phase === "navigating") {
        if (!arrivedAt(c.target, this.dom.doc.location.pathname)) {
          await navigate(c.target, "navigating");
          return;
        }
        if (c.chapter !== chapterPath(c.target)) {
          if (c.reconciling && c.reconcilePhase === "submitting")
            throw new Error(
              "別の章で送った回答の結果を確認できないため、止めました。その章のテスト結果を見てから「Resume saved run」を押してください。",
            );
          c.chapter = chapterPath(c.target)!;
          c.index = 0;
          c.labels = [];
        }
        c.phase = c.reconciling ? (c.reconcilePhase ?? "ready") : "ready";
        if (!c.reconciling) c.materialUrl = "";
        c.target = "";
      }
      if (chapterPath(this.dom.doc.location.pathname) !== c.chapter) {
        if (!c.reconciling)
          throw new Error(
            "別の章が開いているため、止めました。続きの章を開いて「Resume saved run」を押してください。",
          );
        // Straight to a material that was left unfinished. Anything already
        // finished or sent is looked up in the chapter's list first.
        const unfinished =
          chapterPath(c.materialUrl) === c.chapter &&
          ["ready", "opening", "playing", "solving", "prepared"].includes(
            c.reconcilePhase ?? "",
          );
        await navigate(
          unfinished ? c.materialUrl : c.chapter,
          "navigating",
          unfinished ? "Opening the material you left off at…" : undefined,
        );
        return;
      }
      if (c.reconciling) {
        const previousPhase = c.reconcilePhase ?? c.phase;
        await unfold();
        const end = patience(30000);
        while (!lessons(this.dom.doc).length && !end.spent()) {
          guard();
          await this.dom.changed(signal);
        }
        const items = lessons(this.dom.doc);
        if (!items.length) throw new Stalled("教材の一覧が表示されないため、");
        const labels = items.map((item) => item.label);
        const savedLabels = c.labels;
        const sameList =
          labels.length === savedLabels.length &&
          labels.every((label, index) => label === savedLabels[index]);
        const resolveIndex = (index: number) => {
          const label = savedLabels[index];
          if (!label) return -1;
          if (sameList) return index;
          if (savedLabels.filter((item) => item === label).length !== 1)
            return -1;
          const matches = labels.flatMap((item, i) =>
            item === label ? [i] : [],
          );
          return matches.length === 1 ? matches[0] : -1;
        };
        const savedIndex = resolveIndex(c.index);
        const duplicateSaved =
          savedIndex >= 0 &&
          labels.filter((label) => label === labels[savedIndex]).length > 1;
        // Equal title sequences cannot prove that equal-named rows have not
        // swapped. Before trusting a completion marker, verify the saved URL
        // through the ordinary visible control. Never borrow a sibling's pass.
        if (duplicateSaved && items[savedIndex].complete && c.materialUrl) {
          if (!this.dom.scope()) {
            await pace("move");
            this.dom.open(
              { chapter: c.chapter, labels, start: savedIndex },
              savedIndex,
            );
          }
          await until((o) => !["list", "loading"].includes(o.kind), 30000);
          if (this.dom.doc.location.pathname !== c.materialUrl)
            throw new Error(
              "教材の並びが前回と違うため、止めました。このテストの結果をページで確かめてから「Resume saved run」を押してください。回答は送り直しません。",
            );
        }
        if (savedIndex >= 0 && items[savedIndex].complete)
          redone(c.materialUrl);
        if (previousPhase === "submitting") {
          const index = savedIndex;
          if (
            index < 0 ||
            (sameList &&
              labels.filter((l) => l === labels[index]).length > 1 &&
              !c.materialUrl)
          )
            throw new Error(
              "教材の並びが変わり、回答を送ったテストを見分けられないため、止めました。結果をページで確かめてから「Resume saved run」を押してください。回答は送り直しません。",
            );
          c.index = index;
          if (items[c.index].complete) {
            // The official marker resolves the uncertain submission even if
            // the user completed it elsewhere. Do not reopen or resubmit it.
            c.phase = "advancing";
            c.completed++;
          } else {
            c.phase = "submitting";
          }
        } else {
          // A video whose end was not confirmed is like one still playing: the
          // list says whether it is finished, else it plays on.
          let confirmedPrevious = -1;
          if (
            ["passed", "closing", "advancing", "opening-next"].includes(
              previousPhase,
            )
          ) {
            const index = resolveIndex(c.index);
            if (index < 0 || (duplicateSaved && !c.materialUrl))
              throw new Error(
                "前の教材がまだ完了になっていないため、止めました。ページで完了か合格を確かめてから「Resume saved run」を押してください。",
              );
            // Study confirmed a video before the run went past it. It stays
            // finished wherever a replay was left (owner, 2026-12-28).
            const watched = /\/movie\/\d+$/.test(c.materialUrl);
            if (!items[index].complete && !failed(c.materialUrl) && !watched) {
              // Study's quiz list can omit the pass text. Inspect the saved
              // material's result without solving or submitting it again.
              if (!c.materialUrl)
                throw new Error(
                  "前の教材がまだ完了になっていないため、止めました。ページで完了か合格を確かめてから「Resume saved run」を押してください。",
                );
              c.index = index;
              c.labels = labels;
              await this.persist(
                "Checking the previous material's official result…",
              );
              if (!this.dom.scope()) {
                await pace("move");
                this.dom.open(plan(), index);
              }
              const result = await until(
                (o) => !["list", "loading"].includes(o.kind),
                30000,
              );
              if (
                this.dom.doc.location.pathname !== c.materialUrl ||
                result.kind !== "result" ||
                !result.passed
              )
                throw new Error(
                  "前の教材がまだ完了になっていないため、止めました。ページで完了か合格を確かめてから「Resume saved run」を押してください。",
                );
              items[index].complete = true;
            }
            confirmedPrevious = index;
          }
          let start = c.chapter === r.plan.originChapter ? r.plan.start : 0;
          if (start > 0 && savedLabels.length) {
            const selected = resolveIndex(start);
            if (selected < 0)
              throw new Error(
                "教材の並びが変わり、開始位置を見分けられないため、止めました。「Start over from another material」で開始位置を選び直してください。",
              );
            start = selected;
            r.plan.start = start;
          }
          // Keep the saved floor only for an unchanged list. A changed list
          // may contain new unfinished rows before it or after the old end.
          // Passed quiz rows may omit their marker, so an unchanged list must
          // not rewind to its beginning on every resume.
          const position =
            sameList && confirmedPrevious >= 0
              ? confirmedPrevious + 1
              : sameList
                ? Math.min(c.index, items.length)
                : start;
          const first = items.findIndex(
            (item, index) =>
              index >= Math.max(start, position) && !item.complete,
          );
          // Retry limits belong to the actual question, not the page session.
          // Preserve its hash for the same position in an unchanged list or
          // a unique match across changed lists. Rehash changed questions later.
          const previousLabel = savedLabels[c.index];
          const sameMaterial =
            first >= 0 &&
            !!previousLabel &&
            items[first].label === previousLabel &&
            ((sameList && first === c.index) ||
              (labels.filter((label) => label === previousLabel).length === 1 &&
                savedLabels.filter((label) => label === previousLabel)
                  .length === 1));
          // Finished and still open: go on from it as during a run, through
          // the list beside it, instead of closing it first.
          const onward =
            sameList &&
            atSaved() &&
            !!this.dom.scope() &&
            savedIndex >= 0 &&
            (items[savedIndex].complete || confirmedPrevious === savedIndex) &&
            (first === -1 || first > savedIndex);
          c.index = onward ? savedIndex : first < 0 ? items.length : first;
          c.phase = onward ? "advancing" : "ready";
          if (!sameMaterial && !onward) {
            if (this.dom.scope()) await closeOpen();
            c.materialUrl = "";
            c.question = "";
          }
          // An answer filled in but not submitted stays with its own material:
          // Study may show it saved and collapsed when the quiz is reopened.
          if (!sameMaterial || previousPhase !== "prepared") {
            c.answer = null;
            c.quiz = null;
          }
        }
        // A saved pass precedes the completion increment. Save the credit
        // together with leaving reconciliation, even if a close was delayed.
        if (previousPhase === "passed") c.completed++;
        c.labels = labels;
        c.reconciling = false;
        delete c.reconcilePhase;
        await this.persist(
          "Study progress checked. Continuing from the first unfinished material.",
        );
      }
      await this.persist("Checking the saved position…");
      while (true) {
        guard();
        const chapterIndex = r.plan.chapters.findIndex(
          (x) => x.path === c.chapter,
        );
        if (chapterIndex < 0)
          throw new Error(
            "この章は今回の自動学習の対象ではないため、止めました。「Start over from another material」で始め直してください。",
          );
        if (
          !c.labels.length ||
          ["video-ended", "passed", "closing", "advancing"].includes(c.phase)
        )
          await unfold();
        // A page that was just loaded shows its list a moment later.
        if (!this.dom.scope()) {
          const end = patience(30000);
          while (!lessons(this.dom.doc).length && !end.spent()) {
            guard();
            await this.dom.changed(signal);
          }
        }
        if (!c.labels.length) {
          if (this.dom.scope() && c.phase === "ready") await closeOpen();
          if (this.dom.scope())
            throw new Error(
              "教材が開いたままのため、止めました。教材を閉じて「Resume saved run」を押してください。",
            );
          c.labels = lessons(this.dom.doc).map((l) => l.label);
          if (!c.labels.length)
            throw new Stalled(
              "この章に必修教材が見つからないため、",
              "",
              STALL_TRIES,
            );
          await this.persist();
        }
        if (c.phase === "opening-next") {
          // Completion was already counted before the navigation. A restart
          // cannot prove which material a still-open modal belongs to; never
          // replay the click or treat that material as another completed one.
          if (this.dom.scope())
            throw new Error(
              "次の教材へ進む途中で中断されたため、止めました。教材を閉じて「Resume saved run」を押してください。回答は送り直しません。",
            );
          c.phase = "advancing";
        }
        if (c.phase === "advancing") {
          let nextIndex = c.index + 1;
          let nextUrl = "";
          if (this.dom.scope()) {
            await pace("move");
            if (
              c.materialUrl &&
              this.dom.doc.location.pathname !== c.materialUrl
            )
              throw new Error(
                "別の教材が開かれたため、止めました。教材を閉じて「Resume saved run」を押してください。",
              );
            // Keep the old index until the new route and material are both
            // confirmed, including across an interrupted direct transition.
            const rows = lessons(this.dom.doc);
            if (
              rows.length === c.labels.length &&
              rows.every((row, i) => row.label === c.labels[i])
            )
              while (rows[nextIndex]?.complete) nextIndex++;
            if (
              c.completed + c.skipped + nextIndex - c.index - 1 >
              MAX_MATERIALS
            )
              throw new Error(
                "1回の上限の1,000教材に達したため、止めました。「Start over from another material」で続けてください。",
              );
            if (nextIndex < c.labels.length && !rows[nextIndex]?.complete) {
              const deadline = patience(30000);
              while (
                !lessonUnlocked(this.dom.doc, nextIndex) &&
                !deadline.spent()
              ) {
                guard();
                await this.dom.changed(signal);
              }
              if (!lessonUnlocked(this.dom.doc, nextIndex))
                throw new Error(
                  "次の教材がまだ開けないため、止めました。前の動画や確認テストが完了か合格になっているかページで確かめ、済ませてから「Resume saved run」を押してください。",
                );
            }
            guard();
            if (
              nextIndex < c.labels.length &&
              !lessons(this.dom.doc)[nextIndex]?.complete &&
              this.dom.inlineNext(plan(), nextIndex)
            ) {
              const previousPath = this.dom.doc.location.pathname;
              const previousView = this.dom.materialView();
              const previousRead = this.dom.observe(plan());
              const wasVideo = previousPath.includes("/movie/");
              c.phase = "opening-next";
              await this.persist(
                "Opening the next material from Study's visible side list…",
              );
              guard();
              this.dom.openInline(plan(), nextIndex);
              await until((o) => {
                const path = this.dom.doc.location.pathname;
                return (
                  path !== previousPath &&
                  new RegExp(`^${c.chapter}/(?:movie|exercise)/\\d+$`).test(
                    path,
                  ) &&
                  !["list", "loading"].includes(o.kind) &&
                  // A new frame or modal shows the next material, and so does
                  // a different read: a quiz's modal is kept for the video.
                  // A finished video may no longer be readable, but a quiz at
                  // a quiz's address is never what is left of a video.
                  (this.dom
                    .materialView()
                    .some((view) => !previousView.includes(view)) ||
                    (wasVideo &&
                      path.includes("/exercise/") &&
                      ["quiz", "result"].includes(o.kind)) ||
                    differentMaterial(previousRead, o))
                );
              }, 30000);
              nextUrl = this.dom.doc.location.pathname;
            } else {
              // If this layout has no reachable side list, use its ordinary
              // Close control. Never activate hidden or locked background UI.
              this.dom.close();
              await until((o) => o.kind === "list");
            }
          }
          c.skipped += nextIndex - c.index - 1;
          c.index = nextIndex;
          c.stalls = 0;
          c.materialUrl = nextUrl;
          c.question = "";
          c.answer = null;
          c.quiz = null;
          c.phase = "ready";
          await this.persist();
        }
        if (c.index >= c.labels.length) {
          const pending = this.dom.reports();
          c.reports = [
            ...c.reports.filter((x) => x.chapter !== c.chapter),
            ...pending,
          ];
          if (
            r.plan.scope === "chapter" ||
            chapterIndex === r.plan.chapters.length - 1
          ) {
            if (r.plan.scope === "course" && !this.dom.nextChapterDisabled())
              throw new Error(
                "コースに新しい章が増えているため、止めました。「Start over from another material」で始め直してください。",
              );
            r.status = "done";
            c.phase = "done";
            const review = c.notices.filter((n) => n.failed).length;
            await this.persist(
              `Videos and short quizzes finished. ${review ? `${review} ${review === 1 ? "quiz was" : "quizzes were"} not passed and ${review === 1 ? "needs" : "need"} your review. ` : ""}${c.reports.length} reports remain for your review; this is not a claim of full course completion.`,
            );
            return;
          }
          const next = r.plan.chapters[chapterIndex + 1].path;
          const previousRows = this.dom.rows();
          c.target = next;
          c.phase = "navigating";
          await this.persist(
            `Chapter ${chapterIndex + 1}/${r.plan.chapters.length} finished. Opening the next chapter…`,
          );
          await pace("move");
          // The student can use Next during the wait. Keep the old rows
          // for the SPA check and never press a different chapter's button.
          const here = this.dom.doc.location.pathname;
          if (
            here !== next &&
            (here !== c.chapter || !this.dom.nextChapter())
          ) {
            c.phase = "ready";
            c.target = "";
            throw new Error(
              "次の章がまだ開けないため、止めました。ページに出ている条件を済ませてから「Resume saved run」を押してください。",
            );
          }
          // SPA navigation stays in this runner; full navigation resumes from the checkpoint.
          const end = patience(30000);
          while (this.dom.doc.location.pathname !== next && !end.spent()) {
            guard();
            await this.dom.changed(signal);
          }
          if (this.dom.doc.location.pathname !== next)
            throw new Stalled("次の章が開かないため、");
          c.chapter = next;
          c.index = 0;
          c.labels = [];
          c.phase = "ready";
          c.target = "";
          await this.persist();
          // The address can change before the list does. The finished
          // chapter's list must not be read as the new chapter's.
          const listed = patience(30000);
          while (!this.dom.rowsChanged(previousRows)) {
            if (listed.spent())
              throw new Stalled("次の章の教材一覧が表示されないため、");
            guard();
            await this.dom.changed(signal);
          }
          continue;
        }
        if (c.completed + c.skipped >= MAX_MATERIALS)
          throw new Error(
            "1回の上限の1,000教材に達したため、止めました。「Start over from another material」で続きから始めてください。",
          );
        if (
          c.phase === "closing" ||
          c.phase === "passed" ||
          c.phase === "video-ended"
        ) {
          const end = patience(90000);
          if (c.phase === "video-ended") {
            while (
              (!lessons(this.dom.doc)[c.index]?.complete ||
                (c.index + 1 < c.labels.length &&
                  !lessonUnlocked(this.dom.doc, c.index + 1))) &&
              !end.spent()
            ) {
              guard();
              await this.dom.changed(signal);
              await unfold();
            }
            if (
              !lessons(this.dom.doc)[c.index]?.complete ||
              (c.index + 1 < c.labels.length &&
                !lessonUnlocked(this.dom.doc, c.index + 1))
            )
              throw new Stalled(
                "動画は最後まで再生しましたが、ZEN Studyで視聴済みにならないため、",
                "",
                STALL_TRIES,
              );
          }
          c.completed++;
          c.phase = "advancing";
          await this.persist("Official completion confirmed.");
          continue;
        }
        if (!this.dom.scope()) {
          if (c.phase === "submitting") {
            // Reopen only to inspect the official result, never submit again automatically.
            await pace("move");
            this.dom.open(plan(), c.index);
          } else {
            const completed = () => {
              const rows = lessons(this.dom.doc);
              return (
                this.dom.doc.location.pathname === c.chapter &&
                rows.length === c.labels.length &&
                rows.every((row, i) => row.label === c.labels[i]) &&
                rows[c.index]?.complete
              );
            };
            let complete = completed();
            if (!complete) {
              c.phase = "opening";
              await this.persist(
                `Chapter ${chapterIndex + 1}/${r.plan.chapters.length} · material ${c.index + 1}/${c.labels.length} · ${c.labels[c.index]}`,
              );
              await pace("move");
              complete = completed();
            }
            if (complete) {
              c.skipped++;
              c.phase = "advancing";
              await this.persist(
                "Already completed; skipped without replay or an AI request.",
              );
              continue;
            }
            this.dom.open(plan(), c.index);
          }
        }
        // This run's own answer, filled in earlier but not submitted, may be
        // shown saved and collapsed when its quiz is reopened.
        const saved = () =>
          c.answer && c.quiz && c.materialUrl === this.dom.doc.location.pathname
            ? this.dom.answered(c.quiz, c.answer)
            : null;
        let o = await until(
          (s) => !["loading", "list"].includes(s.kind) || !!saved(),
        );
        const path = this.dom.doc.location.pathname;
        if (c.materialUrl && c.materialUrl !== path)
          throw new Error(
            "続きとは別の教材が開いているため、止めました。教材を閉じて「Resume saved run」を押してください。",
          );
        c.materialUrl = path;
        const submitOnce = async (button: HTMLElement) => {
          c.phase = "submitting";
          c.sent = false;
          await this.persist("Submitting once; awaiting the official result…");
          guard();
          this.dom.submit(button);
          c.sent = true;
          c.stalls = 0;
          await this.persist();
          const result = await until((s) => s.kind === "result");
          if (result.kind !== "result" || !result.passed) return retry(path);
          c.phase = "passed";
          await this.persist();
        };
        // Interrupted before the button was pressed: nothing was sent, so the
        // question may be answered, and an old result is not this answer's.
        if (c.phase === "submitting" && !c.sent) {
          c.phase = "prepared";
          c.sent = true;
          if (o.kind === "result") c.answer = null;
        }
        if (o.kind === "loading" && c.phase !== "submitting") {
          // The student turned AI answers off since: this one is theirs.
          if (!r.plan.quizzes) throw new Error(QUIZ_REACHED);
          await pace("check");
          const button = saved();
          if (!button)
            throw new Error(
              "選んだ答えが途中で変わったため、送らずに止めました。続けるには「Resume saved run」を押してください。",
            );
          await submitOnce(button);
          continue;
        }
        if (c.phase === "submitting") {
          if (o.kind !== "result") o = await until((s) => s.kind === "result");
          if (o.kind !== "result" || !o.passed) {
            await retry(path);
            continue;
          }
          c.phase = "passed";
          await this.persist();
          continue;
        }
        if (o.kind === "result") {
          if (!o.passed) {
            // Without quiz answers this result is the student's own.
            if (!r.plan.quizzes && !failed(path))
              throw new Error(QUIZ_NOT_PASSED);
            c.answer = null;
            await retry(path);
            continue;
          }
          redone(path);
          c.phase = "passed";
          await this.persist();
          continue;
        }
        if (o.kind === "video") {
          c.phase = "playing";
          await this.persist("Starting the video…");
          const problem = await this.play(o.video, observe, signal);
          if (problem) {
            if (c.reloaded === path)
              throw new Error(
                `${problem}ページを再読み込みしても直りません。ページの再生ボタンで動画が動くか確かめてから「Resume saved run」を押してください。`,
              );
            // A fresh page gives the material a new player. Once only.
            c.reloaded = path;
            await navigate(
              path,
              "navigating",
              `${problem}ページを1回だけ再読み込みします…`,
            );
            return;
          }
          c.reloaded = "";
          this.video = undefined;
          c.phase = "video-ended";
          await this.persist("Video ended. Waiting for official completion…");
          continue;
        }
        if (o.kind !== "quiz")
          throw new Error(
            "この教材は自動で進められない形式のため、止めました。ページで済ませてから「Resume saved run」を押してください。",
          );
        // Its tries are used up; another one is the student's.
        if (failed(path)) {
          await passOver(path);
          continue;
        }
        if (!r.plan.quizzes) throw new Error(QUIZ_REACHED);
        const shown = Date.now();
        const signature = JSON.stringify(o.quiz),
          initial = JSON.stringify(
            o.inputs.map((a) => a.map((f) => [f.checked, f.value])),
          );
        const hash = await questionHash(o.quiz);
        if (c.question !== hash) {
          c.answer = null;
          c.quiz = null;
          c.retries = {};
          c.question = hash;
        }
        c.phase = "solving";
        await this.persist(
          "Preparing the lecture and materials before answering…",
        );
        const wrong = c.wrong?.url === path ? c.wrong.answers : [];
        if (wrong.length > MAX_QUIZ_RETRIES) {
          await passOver(path, tried());
          continue;
        }
        let answer: Solution;
        try {
          // After a wrong answer the other choices are tried in turn; asking
          // the AI again would take minutes and mostly repeat its answer.
          answer =
            nextSolution(o.quiz, wrong) ??
            validateSolution(
              await this.solve(o.quiz, r, signal, o.pictures),
              o.quiz,
            );
        } catch (error) {
          // Pause and Stop end the run; any other failure on a quiz with
          // choices gets a fallback pick so the run continues (owner, 2026-12-21).
          if (signal.aborted) throw error;
          const fallback = fallbackSolution(
            o.quiz,
            error instanceof Error ? error.message : String(error),
          );
          if (!fallback) throw error;
          answer = fallback;
        }
        guard();
        // Every choice of this quiz was wrong before; never send one again.
        if (alreadyWrong(o.quiz, wrong, answer)) {
          await passOver(path, tried());
          continue;
        }
        await pace("read", shown);
        const fresh = await settled();
        if (
          fresh.kind !== "quiz" ||
          this.dom.doc.location.pathname !== path ||
          JSON.stringify(fresh.quiz) !== signature ||
          JSON.stringify(
            fresh.inputs.map((a) => a.map((f) => [f.checked, f.value])),
          ) !== initial
        )
          throw new Error(
            "答えを考えている間に問題か選択が変わったため、送らずに止めました。続けるには「Resume saved run」を押してください。",
          );
        c.answer = answer;
        c.quiz = o.quiz;
        // Preparing the same quiz again replaces its earlier entry.
        c.notices = c.notices.filter((n) => n.url !== path);
        if (answer.basis)
          c.notices = [
            ...c.notices,
            {
              title: (o.quiz.title || c.labels[c.index] || "Quiz").slice(
                0,
                500,
              ),
              basis: answer.basis,
              detail: answer.explanation.slice(0, 1000),
              url: path,
              failed: false,
            },
          ].slice(-MAX_MATERIALS);
        c.phase = "prepared";
        await this.persist();
        guard();
        this.dom.apply(fresh, answer);
        await this.persist(`Answer prepared: ${answer.explanation}`);
        await pace("check");
        // Study redraws the exercise while it saves the choice, then may show
        // only the chosen option. Accept the full question with the answer
        // selected, or that saved view of it; never anything else.
        const deadline = patience(30000);
        let button: HTMLElement | null = null,
          reason: string | undefined;
        for (;;) {
          const s = observe();
          if (this.dom.doc.location.pathname !== path) break;
          button =
            s.kind === "quiz" &&
            JSON.stringify(s.quiz) === signature &&
            this.dom.matches(s, answer)
              ? s.submit
              : this.dom.answered(o.quiz, answer, fresh.inputs);
          reason = s.kind === "loading" ? s.reason : undefined;
          if (button || !["loading", "quiz"].includes(s.kind)) break;
          if (deadline.spent()) break;
          await this.dom.changed(signal);
        }
        if (!button)
          throw new Error(
            reason ??
              "選んだ答えが途中で変わったため、送らずに止めました。続けるには「Resume saved run」を押してください。",
          );
        await submitOnce(button);
      }
    } catch (thrown) {
      let error = thrown;
      if (thrown instanceof Stalled && !signal.aborted)
        try {
          if (await recover(thrown)) return;
          error = new Error(
            `${thrown.message}止めました。${STALL_TRIES}回開き直しても変わりません。ページを確かめて「Resume saved run」を押してください。回答は送り直しません。${thrown.seen ? `［${thrown.seen}］` : ""}`,
          );
        } catch (e) {
          error = e;
        }
      if (!signal.aborted) {
        r.status = "paused";
        c.message =
          error instanceof Error ? error.message : "Paused for review.";
      }
      this.video?.pause();
      this.video = undefined;
      try {
        await this.persist();
      } catch {
        this.update(r, false);
      }
    } finally {
      this.running = false;
      this.update(r, false);
    }
  }
}
