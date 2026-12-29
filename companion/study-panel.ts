import { StudyDOM, lessons, chapterPath } from "./study-dom";
import { CourseRunner } from "./course-runner";
import { coursePath, STUDY_VERSION, type RunRecord } from "../src/study/model";
import {
  runState,
  chapterTitle,
  failedQuizzes,
  materialTitle,
} from "../src/study/presentation";
import { portRPC } from "../src/study/rpc";
export function mountStudyPanel(shadow: ShadowRoot, fixture = false) {
  if (
    !fixture &&
    !["www.nnn.ed.nico", "nnn.ed.nico"].includes(location.hostname)
  )
    return;
  const section = document.createElement("section");
  section.innerHTML = `<p id="study-connection" class="status" role="status">Connecting to extension…</p><h3 id="study-title">Open a chapter to begin</h3><p id="study-material"></p><div id="study-state" class="state-label">Not started</div><div id="study-status" class="status study-message" role="status"></div><p class="status">Keep this Study tab open. You can switch tabs or close the Zenrich workspace.</p><p id="study-counts" class="counts"></p><div class="controller-actions"><button class="action primary" id="study-resume" disabled>Resume saved run</button><button class="action" id="study-pause" disabled>Pause</button><button class="action danger" id="study-stop" disabled>Stop</button></div><details id="study-new"><summary>Start a new run</summary><p>The preceding lecture and its materials are prepared before AI answers a quiz. Missing text needs the desktop local helper. Reports stay unsubmitted.</p><label for="study-scope">Continue until</label><select id="study-scope"><option value="course">End of this course</option><option value="chapter">End of this chapter</option></select><label for="study-start">Start at</label><select id="study-start"></select><button class="action" id="study-refresh">Refresh material list</button><label class="row"><input id="study-quizzes" type="checkbox" checked/>Answer and submit short quizzes with AI</label><button class="action primary" id="study-run">Start new run</button></details><div id="study-failed" hidden><h3>Not passed: redo these yourself</h3><ul></ul></div><details><summary>Unsubmitted reports</summary><ul id="study-reports"></ul></details>`;
  shadow.querySelector("#study-pane")!.append(section);
  const get = <T extends HTMLElement>(id: string) =>
    section.querySelector<T>("#study-" + id)!;
  const start = get<HTMLButtonElement>("run"),
    resume = get<HTMLButtonElement>("resume"),
    stop = get<HTMLButtonElement>("stop"),
    pause = get<HTMLButtonElement>("pause");
  const select = get<HTMLSelectElement>("start"),
    scope = get<HTMLSelectElement>("scope"),
    quizzes = get<HTMLInputElement>("quizzes");
  const status = get<HTMLElement>("status"),
    connection = get<HTMLElement>("connection");
  const extension = typeof chrome !== "undefined" && !!chrome.runtime?.id;
  const dom = new StudyDOM();
  let rpc: ReturnType<typeof portRPC> | undefined,
    saved: RunRecord | undefined,
    connected = false,
    workspaceConnected = false;
  let port: chrome.runtime.Port | undefined;
  const waiting = new Set<() => void>();
  const render = (r: RunRecord, running: boolean = runner.running) => {
    saved = r;
    const c = r.checkpoint,
      chapter = r.plan.chapters.findIndex((x) => x.path === c.chapter);
    status.textContent = c.message;
    get<HTMLElement>("title").textContent = chapterTitle(r);
    get<HTMLElement>("state").textContent = runState(r);
    get<HTMLElement>("counts").textContent =
      `Chapter ${chapter + 1 || "?"}/${r.plan.chapters.length || "?"} · ${c.completed} processed · ${c.skipped} already complete${failedQuizzes(r).length ? ` · ${failedQuizzes(r).length} not passed` : ""}`;
    get<HTMLElement>("material").textContent = materialTitle(r);
    start.disabled = running || !connected;
    resume.disabled = running || !connected || r.status === "done";
    pause.disabled = !running;
    stop.disabled = !connected || ["done", "stopped"].includes(r.status);
    select.disabled = scope.disabled = quizzes.disabled = running;
    const failed = get<HTMLElement>("failed");
    failed.hidden = !failedQuizzes(r).length;
    failed.querySelector("ul")!.replaceChildren(
      ...failedQuizzes(r).map((quiz) => {
        const li = document.createElement("li");
        li.textContent = quiz.title;
        return li;
      }),
    );
    get<HTMLElement>("reports").replaceChildren(
      ...c.reports.map((report) => {
        const li = document.createElement("li");
        li.textContent = report.title;
        return li;
      }),
    );
  };
  const runner: CourseRunner = new CourseRunner(
    dom,
    (quiz, _record, signal) => rpc!.call("solve", { quiz }, signal, 0),
    (record) => rpc!.call("save", { record }),
    render,
  );
  // The chapter and list that the starting points on show belong to.
  let listed = "";
  const currentList = () =>
    JSON.stringify([
      chapterPath(location.pathname),
      lessons().map((item) => item.label),
    ]);
  const refresh = () => {
    if (runner.running) return;
    listed = currentList();
    const items = lessons();
    select.replaceChildren(
      ...items.map((item) => {
        const o = document.createElement("option");
        o.value = String(item.index);
        o.textContent = `${item.index + 1}. ${item.label}${item.complete ? " · already complete" : ""}`;
        return o;
      }),
    );
    const first = items.find((x) => !x.complete);
    if (first) select.value = String(first.index);
    if (!saved)
      status.textContent = items.length
        ? `${items.length} materials found. Suggested start selected; adjust if needed.`
        : "Open a chapter and refresh the material list.";
  };
  const connect = async () => {
    if (!extension) {
      connection.textContent = `v${STUDY_VERSION} · Install the Edge extension for resumable course automation.`;
      start.disabled = resume.disabled = true;
      return;
    }
    const channel = chrome.runtime.connect({ name: "zenrich.study.page" });
    port = channel;
    const readiness = (ready: boolean) => {
      workspaceConnected = ready;
      if (ready) for (const wake of waiting) wake();
      connection.textContent = `Page v${STUDY_VERSION} · extension v${STUDY_VERSION} · ${ready ? "background processing ready" : "Background processing starts when you choose Start or Resume."}`;
      if (saved) render(saved);
      else start.disabled = !connected;
    };
    rpc = portRPC(channel, (m) => {
      if (m.type === "workspace-state") readiness(m.connected === true);
      if (m.type === "pause") runner.pause(m.reason, !!m.stopped);
      if (m.type === "progress") render(m.record);
    });
    channel.onDisconnect.addListener(() => {
      if (port !== channel) return;
      connected = false;
      workspaceConnected = false;
      for (const wake of waiting) wake();
      const wasRunning = runner.running;
      if (wasRunning) runner.pause("Reconnecting to Study processing…");
      connection.textContent = `v${STUDY_VERSION} · ${wasRunning ? "reconnecting…" : "ready; connects when you start or resume"}`;
      start.disabled = wasRunning;
      resume.disabled = wasRunning || !saved || saved.status === "done";
      if (wasRunning)
        void connect().catch((e) => {
          connection.textContent = String(e);
          start.disabled = false;
        });
    });
    const hello = await rpc.call("hello", { version: STUDY_VERSION });
    connected = true;
    readiness(hello.connected === true);
    if (hello.record) render(hello.record, false);
    else {
      start.disabled = !connected;
      get<HTMLDetailsElement>("new").open = true;
    }
    if (hello.resume) void runner.run(hello.record, hello.reconcile === true);
  };
  get<HTMLButtonElement>("refresh").onclick = refresh;
  const prepare = async () => {
    if (!connected) await connect();
    if (workspaceConnected || fixture) return;
    status.textContent = "Preparing background Study processing…";
    await chrome.runtime.sendMessage({ type: "zenrich.prepare-study" });
    if (connected && !workspaceConnected)
      await new Promise<void>((resolve) => {
        function wake() {
          clearTimeout(timer);
          waiting.delete(wake);
          resolve();
        }
        const timer = setTimeout(wake, 20000);
        waiting.add(wake);
      });
    if (!workspaceConnected)
      throw new Error(
        "Background Study processing could not connect. Open Zenrich and check Settings, then retry.",
      );
  };
  start.onclick = async () => {
    start.disabled = true;
    try {
      await prepare();
      const chapter = chapterPath(location.pathname),
        course = coursePath(location.pathname);
      if (!chapter || !course) throw new Error("Open a chapter first.");
      if (dom.scope() && !lessons().length) {
        dom.close();
        const end = Date.now() + 15000;
        const signal = new AbortController().signal;
        while (dom.scope() && Date.now() < end) await dom.changed(signal);
      }
      if (!select.options.length) refresh();
      // Study can open another chapter without reloading the page. A number
      // chosen from the old list must not select a material in the new one.
      if (select.options.length && listed !== currentList()) {
        refresh();
        if (select.options.length)
          throw new Error(
            "The material list changed. Check the starting point, then start again.",
          );
      }
      if (!select.options.length)
        throw new Error("Wait for the material list and refresh it.");
      const record = await rpc!.call("start", {
        plan: {
          course,
          courseTitle: Array.from(
            document.querySelectorAll<HTMLAnchorElement>("a[href]"),
          )
            .find((a) => new URL(a.href).pathname === course)
            ?.textContent?.trim()
            .slice(0, 500),
          chapters: [],
          originChapter: chapter,
          start: Number(select.value),
          scope: scope.value,
          quizzes: quizzes.checked,
        },
      });
      get<HTMLDetailsElement>("new").open = false;
      await runner.run(record);
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : "Could not start.";
      start.disabled = !connected;
    }
  };
  resume.onclick = async () => {
    if (!saved) return;
    resume.disabled = true;
    try {
      await prepare();
      const selection = await rpc!.call("hello", { version: STUDY_VERSION });
      if (selection.record) saved = selection.record;
      if (!saved) throw new Error("Choose a saved run in the workspace first.");
      const record = await rpc!.call("resume", { runId: saved.id });
      get<HTMLDetailsElement>("new").open = false;
      await runner.run(record, true);
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : "Could not resume.";
      resume.disabled = !connected;
    }
  };
  const halt = (stopped: boolean) => {
    runner.pause(
      stopped
        ? "Stopped. Resume explicitly when ready."
        : "Paused. Return to Study and resume.",
      stopped,
    );
    void rpc
      ?.call(stopped ? "stop" : "pause", { runId: saved?.id })
      .then((record) => {
        if (stopped && record) render(record, false);
      })
      .catch((e) => {
        status.textContent = String(e);
      });
  };
  stop.onclick = () => halt(true);
  pause.onclick = () => halt(false);
  window.addEventListener("pagehide", () => {
    if (
      runner.running &&
      !["discovering", "navigating"].includes(
        runner.record?.checkpoint.phase ?? "",
      )
    )
      runner.pause("Page reloaded. Check the saved position and resume.");
  });
  start.disabled = true;
  refresh();
  void connect().catch((e) => {
    connection.textContent = String(e);
    start.disabled = resume.disabled = true;
  });
}
