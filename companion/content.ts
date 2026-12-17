import { type Capture } from "../src/core/schema";
import { mountStudyPanel } from "./study-panel";
import { claimCompanion } from "./mount";
import { panelStyle } from "./panel-style";
import { STUDY_VERSION } from "../src/study/model";
// Captures and explicitly started Study automation use the visible page only.
// No request interception, cookies, hidden answer keys, or progress spoofing.
const allowed = new Set(["www.nnn.ed.nico", "nnn.ed.nico", "portal.zen.ac.jp"]);
const demo =
  document.documentElement.dataset.zenrichFixture === "true" &&
  location.hostname === "127.0.0.1";
if ((allowed.has(location.hostname) && location.protocol === "https:") || demo)
  mount();
function mount() {
  const host = claimCompanion(
    document,
    typeof chrome !== "undefined" && !!chrome.runtime?.id,
  );
  if (!host) return;
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = panelStyle;
  const root = document.createElement("div");
  // Static author-controlled markup only; captured page text is never rendered as HTML.
  root.innerHTML = `<button class="launcher" aria-expanded="false" aria-controls="panel">Zenrich</button><section id="panel" class="panel" hidden aria-label="Zenrich companion"><header><h2>Zenrich</h2><button aria-label="Close companion">×</button></header><div class="panel-tabs" aria-label="Companion tools"><button id="show-study" aria-pressed="true" aria-controls="study-pane">Study</button><button id="show-capture" aria-pressed="false" aria-controls="capture-pane">Save page</button></div><div id="study-pane"></div><div id="capture-pane" hidden><p>Save a selected passage or a page link to your library.</p><button class="action primary" data-action="capture">Save selected passage</button><button class="action" data-action="bookmark">Bookmark this page</button><label for="deadline">Optional deadline</label><input id="deadline" type="date"/><details><summary>Reading options</summary><button class="action" data-action="reading" aria-pressed="false">Comfortable reading: off</button></details><div id="capture-status" class="status" role="status"></div></div></section>`;
  shadow.append(style, root);
  const edition = document.createElement("p");
  edition.className = "edition";
  edition.textContent = `Zenrich ${STUDY_VERSION} · ${host.dataset.zenrichOwner}`;
  shadow.querySelector("header")!.after(edition);
  document.documentElement.append(host);
  const launcher = shadow.querySelector<HTMLButtonElement>(".launcher")!,
    panel = shadow.querySelector<HTMLElement>(".panel")!,
    status = shadow.querySelector<HTMLElement>("#capture-status")!;
  const close = () => {
    panel.hidden = true;
    launcher.setAttribute("aria-expanded", "false");
    launcher.focus();
  };
  launcher.onclick = () => {
    panel.hidden = !panel.hidden;
    launcher.setAttribute("aria-expanded", String(!panel.hidden));
  };
  shadow.querySelector<HTMLButtonElement>("header button")!.onclick = close;
  shadow.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Escape") close();
  });
  let selection = "";
  let selectionPage = location.href;
  let selectingPanel = false;
  document.addEventListener(
    "pointerdown",
    (event) => {
      const path = event.composedPath();
      selectingPanel = path.includes(host);
      // Browsers can retarget shadow selections to the host in getSelection().
      // Preserve the page selection when pressing a control, but never capture
      // prose selected inside our own panel.
      const target = path[0];
      if (
        selectingPanel &&
        target instanceof Element &&
        !target.closest("button, input, label")
      )
        selection = "";
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (!event.composedPath().includes(host)) selectingPanel = false;
    },
    true,
  );
  document.addEventListener("selectionchange", () => {
    if (selectingPanel || document.activeElement === host) return;
    const s = window.getSelection();
    if (s?.anchorNode?.getRootNode() === shadow) return;
    selection = s?.toString().trim() ? s.toString().slice(0, 100000) : "";
    selectionPage = location.href;
  });
  shadow.querySelectorAll<HTMLButtonElement>("[data-action]").forEach(
    (button) =>
      (button.onclick = async () => {
        const action = button.dataset.action;
        if (action === "reading") {
          const on = button.getAttribute("aria-pressed") !== "true";
          button.setAttribute("aria-pressed", String(on));
          button.textContent = `Comfortable reading: ${on ? "on" : "off"}`;
          let s = document.querySelector("#zenrich-reading-style");
          if (on) {
            s = document.createElement("style");
            s.id = "zenrich-reading-style";
            s.textContent =
              "main p, main li, article p, article li { line-height: 1.9 !important; letter-spacing: .015em !important; }";
            document.head.append(s);
          } else s?.remove();
          return;
        }
        if (
          action === "capture" &&
          (!selection.trim() || selectionPage !== location.href)
        ) {
          status.textContent = "Select a passage on the page first.";
          return;
        }
        const video = document.querySelector("video");
        const url = new URL(location.href);
        url.search = "";
        url.hash = "";
        url.pathname = url.pathname.replace(/;jsessionid=[^/;]+/gi, "");
        const deadline =
          shadow.querySelector<HTMLInputElement>("#deadline")!.value;
        const capture: Capture = {
          format: "zenrich-capture",
          version: 1,
          title: document.title.slice(0, 300) || "Captured page",
          text: action === "capture" ? selection : "",
          url: url.href,
          capturedAt: Date.now(),
          site: location.hostname === "portal.zen.ac.jp" ? "portal" : "study",
          ...(video && Number.isFinite(video.currentTime)
            ? { mediaTime: video.currentTime }
            : {}),
          ...(deadline ? { deadline } : {}),
        };
        try {
          if (typeof chrome !== "undefined" && chrome.runtime?.id) {
            const result = await chrome.runtime.sendMessage({
              type: "zenrich.capture",
              capture,
            });
            if (!result?.ok)
              throw new Error(result?.error ?? "Could not save capture.");
            status.textContent =
              "Saved to your Zenrich extension workspace. Open it from the extension toolbar.";
          } else {
            const u = URL.createObjectURL(
              new Blob([JSON.stringify(capture, null, 2)], {
                type: "application/json",
              }),
            );
            const a = document.createElement("a");
            a.href = u;
            a.download = `zenrich-capture-${Date.now()}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(u), 1000);
            status.textContent =
              "Capture downloaded. Import it in Zenrich → Settings & data.";
          }
        } catch {
          status.textContent =
            "Could not save this capture. Try again or use the userscript download path.";
        }
      }),
  );
  mountStudyPanel(shadow, demo);
  const study = shadow.querySelector<HTMLElement>("#study-pane")!,
    capture = shadow.querySelector<HTMLElement>("#capture-pane")!;
  const studyButton = shadow.querySelector<HTMLButtonElement>("#show-study")!,
    captureButton = shadow.querySelector<HTMLButtonElement>("#show-capture")!;
  const selectPane = (name: "study" | "capture") => {
    study.hidden = name !== "study";
    capture.hidden = name !== "capture";
    studyButton.setAttribute("aria-pressed", String(name === "study"));
    captureButton.setAttribute("aria-pressed", String(name === "capture"));
  };
  studyButton.onclick = () => selectPane("study");
  captureButton.onclick = () => selectPane("capture");
  if (!study.childElementCount) {
    studyButton.hidden = true;
    selectPane("capture");
  }
  if (typeof chrome !== "undefined" && chrome.runtime?.id) {
    const link = document.createElement("a");
    link.className = "workspace-link";
    link.href = chrome.runtime.getURL("workspace/index.html#/study");
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = "Open workspace";
    link.addEventListener("click", (event) => {
      event.preventDefault();
      void chrome.runtime
        .sendMessage({ type: "zenrich.open-workspace" })
        .then((result) => {
          if (!result?.ok)
            link.textContent = "Open workspace from the extension menu";
        })
        .catch(() => {
          link.textContent = "Reload Study, then open workspace";
        });
    });
    shadow
      .querySelector("header")!
      .insertBefore(link, shadow.querySelector("header button"));
  }
}
