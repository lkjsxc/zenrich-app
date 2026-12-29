import { quizSchema, type Quiz, type Solution } from "../src/ai/study";
import type { PictureSource } from "../src/ai/pictures";
import { coursePath } from "../src/study/model";

export type Lesson = { label: string; index: number; complete: boolean };
export type LessonPlan = { chapter: string; labels: string[]; start: number };
export function chapterPath(path: string) {
  return path.match(/^\/courses\/\d+\/chapters\/\d+(?=\/|$)/)?.[0] ?? null;
}
const normalized = (s: string) => s.replace(/\s+/g, " ").trim();
export function visible(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  if (
    !view ||
    !el.isConnected ||
    el.closest('[hidden], [inert], [aria-hidden="true"]')
  )
    return false;
  const style = view.getComputedStyle(el);
  return (
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    el.getClientRects().length > 0
  );
}
// The chapter list remains visually rendered beside Study's modal but is
// aria-hidden/inert for focus management. Read its visible status text only;
// interaction still requires the stricter visible()/enabled() boundary.
function displayedText(el: Element | null) {
  if (
    !el?.isConnected ||
    !el.ownerDocument.defaultView ||
    !el.getClientRects().length
  )
    return "";
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = el.ownerDocument.defaultView.getComputedStyle(node);
    if (
      node.hasAttribute("hidden") ||
      style.display === "none" ||
      style.visibility === "hidden"
    )
      return "";
  }
  return normalized((el as HTMLElement).innerText ?? "");
}
function renderedText(el: Element | null) {
  return el && visible(el)
    ? normalized((el as HTMLElement).innerText ?? "")
    : "";
}
const SOLVED_BADGE =
  '.shoumon-badge[data-testid="shoumon-badge-solved"] > img.shoumon-badge__img[alt=""]';
const FIGURE = "img, svg, canvas";
const UNNAMED_FIGURE = "[図]";
/**
 * A choice that is only a picture is told from the others by its file, which
 * Study keeps when it reorders, folds or signs again the same choices
 * (observed 2026-12-27: `<img alt="">` with a signed query). Undefined for a
 * picture without a lasting address.
 */
function pictureCode(el: Element) {
  const src = el.matches("img") ? el.getAttribute("src") : null;
  if (!src || src.startsWith("blob:")) return undefined;
  const file = src.startsWith("data:") ? src : src.replace(/[?#].*$/s, "");
  let h = 0x811c9dc5;
  for (let i = 0; i < file.length; i++)
    h = Math.imul(h ^ file.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}
/** Where to read a picture. Undefined for one that only this page can draw. */
function pictureSource(el: Element) {
  if (el.matches("img")) {
    const src =
      (el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src;
    return /^(https:|data:image\/)/i.test(src) ? src : undefined;
  }
  if (!el.matches("svg")) return undefined;
  const view = el.ownerDocument.defaultView as unknown as {
    XMLSerializer: typeof XMLSerializer;
  };
  return `data:image/svg+xml,${encodeURIComponent(new view.XMLSerializer().serializeToString(el))}`;
}
const RAISED = "sup, sub";
// Study typesets formulas with MathJax 2 (CommonHTML), observed 2026-12-26: an
// empty preview, the drawn formula in a frame, then a script holding its TeX.
const FORMULA = 'script[type^="math/tex"]';
const DRAWN_FORMULA =
  ".MathJax_Preview, .MathJax_CHTML, .mjx-chtml, .MathJax_Display, .MathJax_SVG, .MathJax";
/**
 * A question's text with each formula as its TeX and each figure as a mark.
 * innerText gives a drawn formula twice, one symbol per line, without telling
 * a power from a factor. The result is the same before and after typesetting.
 */
function sourceText(root: Element) {
  const view = root.ownerDocument.defaultView!;
  let out = "";
  const walk = (el: Element) => {
    if (el.matches(FORMULA)) {
      const display = /mode=display/.test(el.getAttribute("type")!);
      out += `${display ? "\\[" : "\\("}${el.textContent}${display ? "\\]" : "\\)"}`;
      return;
    }
    if (
      el.matches(
        `${DRAWN_FORMULA}, ${SOLVED_BADGE}, script, style, template, noscript`,
      )
    )
      return;
    const style = view.getComputedStyle(el);
    if (style.display === "none") return;
    if (el.matches(FIGURE)) {
      if (style.visibility === "hidden") return;
      const name = normalized(
        el.getAttribute("alt") ||
          el.getAttribute("aria-label") ||
          el.querySelector("title")?.textContent ||
          "",
      );
      // Choices can share one alt text, so a named picture gets its code too.
      const code =
        el.closest(".exercise-item") &&
        !el.closest(".question") &&
        pictureCode(el);
      out += name
        ? ` [図: ${name}${code ? ` ${code}` : ""}] `
        : code
          ? ` [図 ${code}] `
          : ` ${UNNAMED_FIGURE} `;
      return;
    }
    // Without its mark 2<sup>5</sup> would read as 25.
    const raised = el.matches(RAISED);
    if (raised) out += el.tagName === "SUP" ? "^{" : "_{";
    const block =
      el.tagName === "BR" || !/^(inline|contents|$)/.test(style.display);
    if (block) out += "\n";
    for (const node of el.childNodes)
      if (node.nodeType === 3) {
        if (style.visibility !== "hidden") out += node.nodeValue;
      } else if (node.nodeType === 1) walk(node as Element);
    if (block) out += "\n";
    if (raised) out += "}";
  };
  walk(root);
  return normalized(out);
}
const figures = (section: Element) =>
  [...section.querySelectorAll(FIGURE)].filter(
    (el) => !el.matches(SOLVED_BADGE) && !el.closest(DRAWN_FORMULA),
  );
/** Text as shown in an exercise. Plain text without any markup above reads as before. */
function exerciseText(section: Element, el: Element | null) {
  if (!el) return "";
  return section.querySelector(`${FORMULA}, ${RAISED}`) ||
    figures(section).length
    ? sourceText(el)
    : normalized((el as HTMLElement).innerText ?? "");
}
function enabled(el: HTMLElement) {
  return visible(el) && !el.matches(':disabled, [aria-disabled="true"]');
}
/** Dispatch a normal DOM mouse activation with the control's real coordinates.
 * Some controls distinguish keyboard/programmatic activation (detail=0) from
 * a pointer click. This event remains untrusted; no page handlers are patched.
 */
export function activateVisibleControl(el: HTMLElement) {
  if (!enabled(el))
    throw new Error(
      "ページのボタンが押せない状態のため、止めました。ページを確かめて「Resume saved run」を押してください。",
    );
  el.scrollIntoView?.({
    block: "nearest",
    inline: "nearest",
    behavior: "instant",
  });
  const rect = el.getBoundingClientRect();
  const view = el.ownerDocument.defaultView!;
  const MouseEventType = (view as unknown as { MouseEvent: typeof MouseEvent })
    .MouseEvent;
  el.dispatchEvent(
    new MouseEventType("click", {
      bubbles: true,
      cancelable: true,
      composed: true,
      view,
      button: 0,
      detail: 1,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    }),
  );
}
const controlName = (el: HTMLElement) =>
  normalized(
    el.getAttribute("aria-label") ||
      el.innerText ||
      (el as HTMLInputElement).value ||
      "",
  );
function namedButton(root: ParentNode, names: string[]) {
  const matches = [
    ...root.querySelectorAll<HTMLElement>('button, a[href], [role="button"]'),
  ].filter(
    (el) =>
      enabled(el) &&
      names.includes(normalized(el.getAttribute("aria-label") || el.innerText)),
  );
  if (matches.length > 1)
    throw new Error(
      "同じ名前のボタンが複数あり、選べないため止めました。ページで操作してから「Resume saved run」を押してください。",
    );
  return matches[0];
}
function lessonButtons(doc: Document) {
  return [
    ...doc.querySelectorAll<HTMLButtonElement>(
      '[aria-label="必修教材リスト"] button',
    ),
  ];
}
/**
 * With a material enlarged, Study folds the list beside it to icons: a row
 * keeps its title only as the button's aria-label, and shows no 視聴済み (from
 * Study's own code, 2026-12-28). See StudyDOM.unfold.
 */
const lessonTitle = (button: HTMLElement) =>
  normalized(button.innerText) ||
  normalized(button.getAttribute("aria-label") ?? "");
function matchesLessons(doc: Document, plan: LessonPlan) {
  const buttons = lessonButtons(doc);
  if (
    chapterPath(doc.location.pathname) !== plan.chapter ||
    buttons.length !== plan.labels.length ||
    buttons.some((b, i) => lessonTitle(b) !== plan.labels[i])
  )
    throw new Error(
      "教材の一覧が変わったため、止めました。続けるには「Resume saved run」を押してください。",
    );
  return buttons;
}
export function lessons(doc = document): Lesson[] {
  return lessonButtons(doc).map((button, index) => {
    const label = lessonTitle(button);
    const status = displayedText(
      button.closest("li") ?? button.parentElement,
    ).replace(label, "");
    return {
      label,
      index,
      complete:
        /視聴済み|受講済み|合格|正解/.test(status) &&
        !/不合格|不正解/.test(status),
    };
  });
}
export function lessonUnlocked(doc: Document, index: number) {
  const button = lessonButtons(doc)[index];
  return (
    !!button &&
    !!displayedText(button) &&
    !button.matches(':disabled, [aria-disabled="true"]')
  );
}
export function createPlan(doc: Document, start: number): LessonPlan {
  const chapter = chapterPath(doc.location.pathname);
  const items = lessons(doc);
  if (!chapter || !items.length || !items[start])
    throw new Error(
      "Open a chapter's material list and choose where to start.",
    );
  return { chapter, labels: items.map((x) => x.label), start };
}
export type Observation =
  /** reason: why the page is not ready yet, shown if it never becomes ready. */
  | { kind: "loading"; reason?: string }
  | { kind: "list" }
  | { kind: "video"; video: HTMLVideoElement }
  | {
      kind: "quiz";
      quiz: Quiz;
      /** Kept out of the quiz: signed addresses change on every visit. */
      pictures: PictureSource[];
      inputs: HTMLInputElement[][];
      submit: HTMLElement;
    }
  | { kind: "result"; passed: boolean }
  | { kind: "blocked"; reason: string };

/**
 * Whether two reads show different materials. Study keeps its material modal
 * mounted while the side list switches materials, and renders videos in the
 * modal itself rather than in a material frame, so a frame or modal change
 * alone cannot show that a quiz gave way to the next video.
 */
export function differentMaterial(before: Observation, after: Observation) {
  // Only a material that was fully read before can be told apart.
  if (!["video", "quiz", "result"].includes(before.kind)) return false;
  if (before.kind !== after.kind) return true;
  if (before.kind === "video" && after.kind === "video")
    return (
      before.video !== after.video ||
      before.video.currentSrc !== after.video.currentSrc
    );
  if (before.kind === "quiz" && after.kind === "quiz")
    return JSON.stringify(before.quiz) !== JSON.stringify(after.quiz);
  return false;
}

export class StudyDOM {
  constructor(readonly doc: Document = document) {}
  /** Wake on page changes, including inside a same-origin exercise frame.
   * A History API change alone has no event, and media clocks can stall
   * without one. Keep a watchdog for those cases. */
  changed(signal: AbortSignal, video?: HTMLVideoElement) {
    return new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const docs = video ? [] : this.documents();
      const observer = new this.doc.defaultView!.MutationObserver(wake);
      const events = ["ended", "error", "pause", "playing"];
      const timer = setTimeout(wake, 500);
      function wake() {
        clearTimeout(timer);
        observer.disconnect();
        for (const doc of docs) doc.removeEventListener("load", wake, true);
        for (const name of events) video?.removeEventListener?.(name, wake);
        signal.removeEventListener("abort", wake);
        if (signal.aborted) reject(signal.reason);
        else resolve();
      }
      signal.addEventListener("abort", wake, { once: true });
      for (const doc of docs) {
        observer.observe(doc, {
          attributes: true,
          childList: true,
          characterData: true,
          subtree: true,
        });
        doc.addEventListener("load", wake, true);
      }
      for (const name of events) video?.addEventListener?.(name, wake);
      if (video?.ended || video?.error) wake();
    });
  }
  /** The material list on screen, to tell it from the next chapter's. */
  rows() {
    const items = lessons(this.doc);
    return lessonButtons(this.doc).map((button, i) => ({
      button,
      ...items[i],
    }));
  }
  rowsChanged(before: ReturnType<StudyDOM["rows"]>) {
    const now = this.rows();
    return (
      now.length > 0 &&
      (now.length !== before.length ||
        now.some(
          (row, i) =>
            row.button !== before[i].button ||
            row.label !== before[i].label ||
            row.complete !== before[i].complete,
        ))
    );
  }
  courseChapters() {
    const course = coursePath(this.doc.location.pathname);
    const seen = new Set<string>();
    return [...this.doc.querySelectorAll<HTMLAnchorElement>("a[href]")]
      .filter(visible)
      .flatMap((a) => {
        const u = new URL(a.href, this.doc.location.href);
        if (
          u.origin !== this.doc.location.origin ||
          !course ||
          !new RegExp(`^${course}/chapters/\\d+$`).test(u.pathname) ||
          seen.has(u.pathname)
        )
          return [];
        seen.add(u.pathname);
        return [{ path: u.pathname, title: renderedText(a).slice(0, 500) }];
      });
  }
  reports() {
    const chapter = chapterPath(this.doc.location.pathname);
    if (!chapter) return [];
    return [
      ...this.doc.querySelectorAll<HTMLElement>(
        '[aria-label="レポートリスト"] button',
      ),
    ]
      .filter((b) => {
        // As in lessons(): a word in the title is not the report's status.
        // A row with nothing beside the button can only show it inside.
        const row = renderedText(b.closest("li") ?? b.parentElement);
        const text = row.replace(normalized(b.innerText), "").trim() || row;
        return !/提出済み|受講済み|合格/.test(text) || /不合格/.test(text);
      })
      .map((b) => ({ chapter, title: normalized(b.innerText).slice(0, 500) }));
  }
  nextChapterDisabled() {
    const root = this.doc.querySelector('[aria-label="ページネーション"]');
    const next = [
      ...(root?.querySelectorAll<HTMLElement>("button, a[href]") ?? []),
    ].filter(
      (b) => normalized(b.getAttribute("aria-label") || b.innerText) === "次へ",
    );
    if (next.length !== 1)
      throw new Error(
        "最後の章かどうかを確認できないため、止めました。ページを再読み込みして「Resume saved run」を押してください。",
      );
    return next[0].matches(':disabled, [aria-disabled="true"]');
  }
  nextChapter() {
    const root = this.doc.querySelector('[aria-label="ページネーション"]');
    if (!root)
      throw new Error(
        "「次へ」ボタンが見つからないため、止めました。次の章を開いて「Resume saved run」を押してください。",
      );
    const candidates = [
      ...root.querySelectorAll<HTMLElement>("button, a[href]"),
    ].filter(
      (b) => normalized(b.getAttribute("aria-label") || b.innerText) === "次へ",
    );
    if (candidates.length !== 1)
      throw new Error(
        "「次へ」ボタンを見分けられないため、止めました。次の章を開いて「Resume saved run」を押してください。",
      );
    if (!enabled(candidates[0])) return false;
    candidates[0].click();
    return true;
  }
  navigate(path: string) {
    if (
      !/^\/courses\/\d+(?:\/chapters\/\d+(?:\/(?:movie|exercise)\/\d+)?)?$/.test(
        path,
      ) ||
      coursePath(path) !== coursePath(this.doc.location.pathname)
    )
      throw new Error("Navigation outside this course was refused.");
    this.doc.location.assign(path);
  }
  documents(): Document[] {
    const result = [this.doc];
    for (let i = 0; i < result.length && i < 8; i++) {
      for (const frame of result[i].querySelectorAll<HTMLIFrameElement>(
        'iframe[title="教材"], iframe[data-zenrich-material]',
      )) {
        if (!visible(frame)) continue;
        try {
          const d = frame.contentDocument;
          if (
            d?.body &&
            d.location.origin === this.doc.location.origin &&
            !result.includes(d)
          )
            result.push(d);
        } catch {
          /* Cross-origin players are unsupported; never bypass their boundary. */
        }
      }
    }
    return result;
  }
  scope() {
    return this.doc.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="教材モーダル"]',
    );
  }
  /**
   * The control that gives the material's window its normal width again, there
   * only while the list beside it is folded and cannot tell what is finished.
   */
  foldedBy() {
    const modal = this.scope();
    return modal ? namedButton(modal, ["縮小する"]) : undefined;
  }
  open(plan: LessonPlan, index: number) {
    if (this.doc.location.pathname !== plan.chapter)
      throw new Error(
        "別の章に移動したため、止めました。元の章を開いて「Resume saved run」を押してください。",
      );
    const buttons = matchesLessons(this.doc, plan);
    const button = buttons[index];
    if (!button || !enabled(button))
      throw new Error(
        "次の教材がまだ開けないため、止めました。前の教材を済ませてから「Resume saved run」を押してください。",
      );
    button.click();
  }
  inlineNext(plan: LessonPlan, index: number) {
    if (!this.scope()) return null;
    const button = matchesLessons(this.doc, plan)[index];
    if (
      !button ||
      !displayedText(button) ||
      button.closest("[inert]") ||
      button.matches(':disabled, [aria-disabled="true"]')
    )
      return null;
    for (let node: Element | null = button; node; node = node.parentElement)
      if (this.doc.defaultView!.getComputedStyle(node).opacity === "0")
        return null;
    // Study's side list can be aria-hidden for focus management while still
    // being an ordinary pointer target. Never remove aria-hidden/inert or click
    // through an overlay: require the real hit-test to reach this exact button.
    button.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
      behavior: "instant",
    });
    const rect = button.getBoundingClientRect();
    const view = this.doc.defaultView!;
    const left = Math.max(0, rect.left),
      right = Math.min(view.innerWidth, rect.right);
    const top = Math.max(0, rect.top),
      bottom = Math.min(view.innerHeight, rect.bottom);
    if (right <= left || bottom <= top || !this.doc.elementFromPoint)
      return null;
    const hit = this.doc.elementFromPoint(
      (left + right) / 2,
      (top + bottom) / 2,
    );
    return hit && button.contains(hit) ? button : null;
  }
  openInline(plan: LessonPlan, index: number) {
    const button = this.inlineNext(plan, index);
    if (!button)
      throw new Error(
        "次の教材を一覧から開けなかったため、止めました。教材を閉じて「Resume saved run」を押してください。",
      );
    button.click();
  }
  materialView() {
    // A changed outer route alone can precede the new iframe's content. Wait
    // for its visible document (or the modal for non-frame layouts) to change.
    const views: Element[] = this.documents()
      .slice(1)
      .map((d) => d.body);
    const modal = this.scope();
    if (modal) views.push(modal);
    return views;
  }
  close() {
    const modal = this.scope();
    const button = modal && namedButton(modal, ["閉じる"]);
    if (!button)
      throw new Error(
        "教材の「閉じる」ボタンが見つからないため、止めました。教材を閉じて「Resume saved run」を押してください。",
      );
    button.click();
  }
  observe(plan: LessonPlan): Observation {
    if (chapterPath(this.doc.location.pathname) !== plan.chapter)
      return {
        kind: "blocked",
        reason:
          "別の章に移動したため、止めました。元の章を開いて「Resume saved run」を押してください。",
      };
    const modal = this.scope();
    if (!modal && this.doc.location.pathname === plan.chapter)
      return { kind: "list" };
    if (!modal) return { kind: "loading" };
    const title = renderedText(modal.querySelector("h1,h2,h3"));
    if (/レポート|試験|期末|中間試験|exam|report/i.test(title))
      return {
        kind: "blocked",
        reason:
          "レポートか試験のため、止めました。自分で済ませてから「Resume saved run」を押してください。",
      };
    for (const doc of this.documents()) {
      if (doc !== this.doc && /\/result(?:\/|$)/.test(doc.location.pathname)) {
        const text = renderedText(doc.body);
        if (!text) return { kind: "loading" };
        // Study changes the address before it draws the result. Until then the
        // question is still shown, and above it the previous attempt's result,
        // which must not be read as this one's. Its button shows dots while
        // an answer is being sent.
        if (
          [...doc.querySelectorAll<HTMLElement>("button, .loading-dots")].some(
            (el) =>
              visible(el) &&
              (el.matches(".loading-dots") ||
                normalized(el.innerText) === "答え合わせ"),
          )
        )
          return { kind: "loading" };
        // The result page shows both the first and latest attempt. An old
        // failure must not mask a later pass, and explanation prose must not
        // decide completion. Read only the labeled, rendered summary rows.
        const rows = [...doc.querySelectorAll("li, [role='listitem']")]
          .map(renderedText)
          .map((row) =>
            row.match(
              /^(初回|前回)\s+(不合格|合格)\s*\(点数\s*\d+\s*\/\s*\d+\)/,
            ),
          )
          .filter((row): row is RegExpMatchArray => !!row);
        const latest = rows.some((row) => row[1] === "前回") ? "前回" : "初回";
        const outcomes = rows.filter((row) => row[1] === latest);
        if (outcomes.length !== 1)
          return {
            kind: "blocked",
            reason:
              "テストの結果を読み取れないため、止めました。ページで結果を確かめてから「Resume saved run」を押してください。回答は送り直していません。",
          };
        return { kind: "result", passed: outcomes[0][2] === "合格" };
      }
      const section = [
        ...doc.querySelectorAll<HTMLElement>("section.exercise"),
      ].find(visible);
      if (section) {
        const submit = namedButton(doc, ["答え合わせ"]);
        if (!submit) {
          const disabled = [
            ...doc.querySelectorAll<HTMLElement>("button"),
          ].find((b) => visible(b) && normalized(b.innerText) === "答え合わせ");
          if (!disabled) return { kind: "loading" };
        }
        const items = [
          ...section.querySelectorAll<HTMLElement>(".exercise-item"),
        ].filter(visible);
        const inputs: HTMLInputElement[][] = [];
        const questions: Quiz["questions"] = [];
        const read = (el: Element | null) =>
          el && visible(el) ? exerciseText(section, el) : "";
        const pictures: PictureSource[] = [];
        const look = (at: string, el: Element | null) => {
          for (const figure of el ? figures(el) : []) {
            const url = pictureSource(figure);
            if (url) pictures.push({ at, url });
          }
        };
        look("statement", section.querySelector(".statement"));
        if (section.querySelector("video, audio"))
          return {
            kind: "blocked",
            reason:
              "動画や音声を使う問題のため、止めました。ページで答えてから「Resume saved run」を押してください。",
          };
        // A drawn formula is read from the TeX that MathJax keeps beside it.
        if (
          [...section.querySelectorAll("math, mjx-container")].some(
            (el) => !el.closest(DRAWN_FORMULA),
          ) ||
          [
            ...section.querySelectorAll(
              '[id^="MathJax-Element-"][id$="-Frame"]',
            ),
          ].some(
            (el) => !doc.getElementById(el.id.slice(0, -6))?.matches(FORMULA),
          )
        )
          return {
            kind: "blocked",
            reason:
              "数式を文字として読み取れない問題のため、止めました。ページで答えてから「Resume saved run」を押してください。",
          };
        for (const [i, item] of items.entries()) {
          if (item.querySelector("textarea, select, [contenteditable=true]"))
            return {
              kind: "blocked",
              reason:
                "自動で答えられない記述式の問題のため、止めました。ページで答えてから「Resume saved run」を押してください。",
            };
          // Audio choices are drawn without inputs.
          if (item.querySelector('[role="radio"]:not(input)'))
            return {
              kind: "blocked",
              reason:
                "音声を聞いて選ぶ問題のため、止めました。ページで答えてから「Resume saved run」を押してください。",
            };
          const fields = [
            ...item.querySelectorAll<HTMLInputElement>(
              'input[type="radio"], input[type="checkbox"], input[type="text"]',
            ),
          ].filter(visible);
          if (!fields.length || fields.some((f) => f.disabled))
            return { kind: "loading" };
          const kind =
            fields[0].type === "radio"
              ? "single"
              : fields[0].type === "checkbox"
                ? "multiple"
                : "word";
          if (
            fields.some((f) => f.type !== fields[0].type) ||
            (kind === "word" && fields.length !== 1)
          )
            return {
              kind: "blocked",
              reason:
                "自動で答えられない形式の問題のため、止めました。ページで答えてから「Resume saved run」を押してください。",
            };
          const options =
            kind === "word"
              ? []
              : fields.map((f, j) => {
                  const labelled = (f.getAttribute("aria-labelledby") ?? "")
                    .split(/\s+/)
                    .map((id) => doc.getElementById(id));
                  // Labels can be aria-hidden because the radio already exposes their name.
                  for (const shown of [labelled, [...(f.labels ?? [])]]) {
                    const text = normalized(
                      shown.map((el) => exerciseText(section, el)).join(" "),
                    );
                    if (!text) continue;
                    shown.forEach((el) =>
                      look(`q${i + 1} choice ${j + 1}`, el),
                    );
                    return text;
                  }
                  look(`q${i + 1} choice ${j + 1}`, f.parentElement);
                  return normalized(read(f.parentElement));
                });
          look(`q${i + 1}`, item.querySelector(".question"));
          questions.push({
            id: `q${i + 1}`,
            text: read(item.querySelector(".question")),
            kind,
            options,
          });
          inputs.push(fields);
        }
        // One of several choices that can be told apart is picked even by an
        // AI that cannot see (a wrong pick is tried again; owner, 2026-12-21:
        // 4択 should not stop the run). Choices that all read alike cannot be
        // told apart, so none of them is picked.
        if (
          questions.some((q) =>
            q.options.some((option) => option.includes(UNNAMED_FIGURE)),
          )
        )
          return {
            kind: "blocked",
            reason:
              "図の中身を見ないと答えられない問題のため、止めました。ページで答えてから「Resume saved run」を押してください。",
          };
        const parsed = quizSchema.safeParse({
          title,
          statement: read(section.querySelector(".statement")),
          questions,
        });
        // Study re-renders the exercise while it saves a selected choice, and
        // while a material first loads, so text can be missing for a moment.
        // An incomplete read is a page that is not ready yet, not a final
        // state: the runner waits for it and pauses with this reason only if
        // the question stays unreadable.
        if (!parsed.success)
          return {
            kind: "loading",
            reason:
              "問題文を最後まで読み取れないため、止めました。ページで答えてから「Resume saved run」を押してください。",
          };
        const button =
          submit ??
          [...doc.querySelectorAll<HTMLElement>("button")].find(
            (b) => visible(b) && normalized(b.innerText) === "答え合わせ",
          )!;
        return {
          kind: "quiz",
          quiz: parsed.data,
          pictures,
          inputs,
          submit: button,
        };
      }
      const video = [...doc.querySelectorAll<HTMLVideoElement>("video")].find(
        visible,
      );
      if (video) return { kind: "video", video };
    }
    return { kind: "loading" };
  }
  apply(
    observation: Extract<Observation, { kind: "quiz" }>,
    solution: Solution,
  ) {
    for (const [i, fields] of observation.inputs.entries()) {
      const answer = solution.answers[i];
      if (observation.quiz.questions[i].kind === "word") {
        const input = fields[0];
        if (input.maxLength > 0 && answer.text.length > input.maxLength)
          throw new Error(
            "AIの答えが入力欄に収まらないため、止めました。ページで答えてから「Resume saved run」を押してください。",
          );
        const view = input.ownerDocument.defaultView!;
        const setter = Object.getOwnPropertyDescriptor(
          (view as unknown as { HTMLInputElement: typeof HTMLInputElement })
            .HTMLInputElement.prototype,
          "value",
        )?.set;
        if (!setter)
          throw new Error(
            "入力欄に書き込めないため、止めました。ページで答えてから「Resume saved run」を押してください。",
          );
        setter.call(input, answer.text);
        const EventType = (view as unknown as { Event: typeof Event }).Event;
        input.dispatchEvent(new EventType("input", { bubbles: true }));
        input.dispatchEvent(new EventType("change", { bubbles: true }));
      } else {
        for (const [j, input] of fields.entries()) {
          const desired = answer.choices.includes(j + 1);
          if (input.checked !== desired) {
            if (input.type === "radio" && !desired) continue;
            activateVisibleControl(input);
          }
        }
      }
    }
  }
  matches(
    observation: Extract<Observation, { kind: "quiz" }>,
    solution: Solution,
  ) {
    return observation.inputs.every((fields, i) =>
      fields.every((input, j) =>
        observation.quiz.questions[i].kind === "word"
          ? input.value === solution.answers[i].text
          : input.checked === solution.answers[i].choices.includes(j + 1),
      ),
    );
  }
  /**
   * Study collapses a choice list to the selected option once it saves the
   * choice, so a full re-read no longer sees the other options or may fail
   * outright. Confirm the prepared answer from what the exercise shows: its
   * statement is displayed, and either the inputs that were filled in still
   * hold the answer, or the chosen options are shown and none of the others.
   * Returns the enabled answer button, or null while that is not certain.
   */
  answered(
    quiz: Quiz,
    solution: Solution,
    inputs: HTMLInputElement[][] = [],
  ): HTMLElement | null {
    if (solution.answers.length !== quiz.questions.length) return null;
    for (const doc of this.documents()) {
      const section = [
        ...doc.querySelectorAll<HTMLElement>("section.exercise"),
      ].find(visible);
      if (!section) continue;
      const submit = namedButton(doc, ["答え合わせ"]);
      let text = exerciseText(section, section);
      if (!submit || !text.includes(quiz.statement)) return null;
      if (
        inputs.length === quiz.questions.length &&
        inputs.every(
          (fields, i) =>
            fields.length > 0 &&
            fields.every(
              (input, j) =>
                section.contains(input) &&
                (quiz.questions[i].kind === "word"
                  ? input.value === solution.answers[i].text
                  : input.checked ===
                    solution.answers[i].choices.includes(j + 1)),
            ),
        )
      )
        return submit;
      // A word answer is only ever confirmed from its own field.
      if (quiz.questions.some((q) => q.kind === "word")) return null;
      const chosen = quiz.questions.flatMap((q, i) =>
        solution.answers[i].choices.map((n) => q.options[n - 1] ?? ""),
      );
      const others = quiz.questions.flatMap((q, i) =>
        q.options.filter(
          (_, j) => !solution.answers[i].choices.includes(j + 1),
        ),
      );
      if (
        !chosen.length ||
        chosen.some((label) => !label || !text.includes(label))
      )
        return null;
      // Read the longest texts first, so an option quoted in the statement or
      // contained in a chosen label is not mistaken for an unchosen option
      // still on display, nor a chosen label for the longer option around it.
      const known = [
        quiz.statement,
        ...quiz.questions.map((q) => q.text),
        ...chosen,
      ];
      for (const label of [...known, ...others]
        .filter(Boolean)
        .sort((a, b) => b.length - a.length)) {
        if (!known.includes(label) && text.includes(label)) return null;
        text = text.split(label).join("\n");
      }
      return submit;
    }
    return null;
  }
  /**
   * Study's own control for taking a quiz again, on its result page:
   * 「再受講する」, the only button in the result's footer (observed 2026-12-26).
   * That place or a similar wording is enough, should Study rename it, but
   * only when exactly one enabled control matches.
   */
  retryButton(): HTMLElement | null {
    const found = this.resultControls().filter(
      (el) =>
        enabled(el) &&
        (!!el.closest(".evaluate-button") ||
          /もう(?:一|1|１)度|もう(?:一|1|１)回|再受講|再挑戦|再チャレンジ|リトライ|再受験|再テスト|再解答|(?:やり|解き|とき|受け)(?:直|なお)/.test(
            controlName(el),
          )) &&
        !/動画|視聴|再生|レポート|試験|解説|教材|資料|講義|授業|学習|見る|読む|聞く/.test(
          controlName(el),
        ),
    );
    return found.length === 1 ? found[0] : null;
  }
  /** What the result page offers, to explain why a retry was not possible. */
  resultControls() {
    return this.documents()
      .filter(
        (d) => d !== this.doc && /\/result(?:\/|$)/.test(d.location.pathname),
      )
      .flatMap((d) => [
        ...d.querySelectorAll<HTMLElement>(
          'button, a[href], [role="button"], input[type="submit"], input[type="button"]',
        ),
      ])
      .filter((el) => visible(el) && !!controlName(el));
  }
  /**
   * Report the student's own clicks and keys on the page, so that a pause they
   * made can be told from one the browser or the system made. Events made by
   * scripts do not count.
   */
  onStudentInput(video: HTMLVideoElement, act: () => void) {
    const docs = new Set([this.doc, video.ownerDocument ?? this.doc]);
    const types = ["pointerdown", "mousedown", "touchstart", "keydown"];
    const listener = (event: Event) => {
      if (event.isTrusted) act();
    };
    const each = (change: (doc: Document, type: string) => void) =>
      docs.forEach((doc) => types.forEach((type) => change(doc, type)));
    each((doc, type) =>
      doc.addEventListener(type, listener, { capture: true, passive: true }),
    );
    return () =>
      each((doc, type) =>
        doc.removeEventListener(type, listener, { capture: true }),
      );
  }
  submit(button: HTMLElement) {
    if (!enabled(button))
      throw new Error(
        "ボタンが押せる状態にならないため、止めました。ページで操作してから「Resume saved run」を押してください。",
      );
    activateVisibleControl(button);
  }
}
