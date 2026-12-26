// A synthetic ZEN Study chapter: a two-second video and a four-choice
// practice in a modal, as the real page renders them. No runner here; the
// web demo (study.ts) and the desktop fixture each drive it. When its AI always
// fails, the fixture server lists a second practice before the first one, whose
// choices are only pictures: the run has to try them in turn. Otherwise it
// lists a written practice about a figure after the first one.
export {};
const path = "/courses/1/chapters/2";
history.replaceState(null, "", path);
const chapter = document.querySelector<HTMLElement>("#chapter")!;
const material = document.querySelector<HTMLElement>("#material")!;
let submissions = 0,
  directMoves = 0,
  listReturns = 0;
const navigationCounts = () => {
  document.querySelector("#navigation-counts")!.textContent =
    `Direct material moves: ${directMoves} · List returns: ${listReturns}`;
};
// A real, two-second silent WAV drives the browser's media clock and ended event.
const data = new Uint8Array(44 + 32000 * 2),
  view = new DataView(data.buffer);
const chars = (at: number, s: string) =>
  [...s].forEach((c, i) => (data[at + i] = c.charCodeAt(0)));
chars(0, "RIFF");
view.setUint32(4, data.length - 8, true);
chars(8, "WAVEfmt ");
view.setUint32(16, 16, true);
view.setUint16(20, 1, true);
view.setUint16(22, 1, true);
view.setUint32(24, 16000, true);
view.setUint32(28, 32000, true);
view.setUint16(32, 2, true);
view.setUint16(34, 16, true);
chars(36, "data");
view.setUint32(40, data.length - 44, true);
const media = URL.createObjectURL(new Blob([data], { type: "audio/wav" }));
const buttons = [...chapter.querySelectorAll("button")].filter((b) =>
  b.closest("li"),
);
const quizzes: Record<
  string,
  {
    statement: string;
    correct: string;
    pictures?: boolean;
    figure?: boolean;
    written?: boolean;
  }
> = {
  "Four-choice practice": {
    statement: "What is 2 + 2?",
    correct: "2",
    figure: true,
  },
  "Misleading practice": {
    statement: "What is 10 - 4?",
    correct: "4",
    pictures: true,
  },
  "Written practice": {
    statement: "Which number does the figure show?",
    correct: "34",
    written: true,
  },
};
function open(index: number) {
  const title = buttons[index].textContent!;
  if (material.childElementCount) directMoves++;
  navigationCounts();
  history.replaceState(
    null,
    "",
    `${path}/${index === 0 ? "movie" : "exercise"}/${index + 1}`,
  );
  chapter.setAttribute("aria-hidden", "true");
  material.innerHTML = `<div role="dialog" aria-label="教材モーダル"><h3>${title}</h3><iframe title="教材" src="/companion/study-material.html"></iframe><button id="close">閉じる</button></div>`;
  material.querySelector<HTMLButtonElement>("#close")!.onclick = () => {
    listReturns++;
    navigationCounts();
    material.replaceChildren();
    chapter.removeAttribute("aria-hidden");
    history.replaceState(null, "", path);
  };
  const frame = material.querySelector("iframe")!;
  frame.onload = () => {
    const doc = frame.contentDocument!;
    if (index === 0) {
      doc.body.innerHTML = "<video controls muted></video>";
      const video = doc.querySelector("video")!;
      video.src = media;
      video.onended = () => {
        document.querySelector("#watched")!.textContent = "視聴済み";
      };
    } else {
      const quiz = quizzes[title];
      const picture = (text: string) =>
        `<img alt="" src="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><text y="30">${text}</text></svg>`)}">`;
      const choice = (n: number) => (quiz.pictures ? picture(`${n}`) : n);
      let first = "";
      const answered = () =>
        doc.querySelector<HTMLInputElement>(
          quiz.written ? "input" : "input:checked",
        )?.value;
      const ask = () => {
        // The question shows the earlier attempts above it, as Study does.
        doc.body.innerHTML = `${first ? `<ul><li>初回 ${first}</li></ul>` : ""}<section class="exercise"><div class="statement">${quiz.statement}</div><ul><li class="exercise-item"><div class="question">【選択肢】${quiz.figure ? picture("?") : ""}</div><div class="choice-options">${[3, 4, 5, 6].map((n, i) => `<label><input type="radio" name="answer" value="${i + 1}"/><span>${choice(n)}</span></label>`).join("")}</div></li></ul></section><button disabled>答え合わせ</button>`;
        const submit = doc.querySelector("button")!;
        if (quiz.written) {
          doc.querySelector(".statement")!.innerHTML += picture(quiz.correct);
          doc.querySelector(".question")!.textContent = "";
          doc.querySelector(".choice-options")!.outerHTML =
            '<input type="text"/>';
          doc.querySelector("input")!.oninput = () => {
            submit.disabled = !answered();
          };
        }
        const statement = doc.querySelector(".statement")!;
        doc.querySelector("section")!.addEventListener("change", () => {
          if (quiz.written) return;
          // A slow save: Study re-renders the exercise after a choice is
          // selected, and its text stays missing past the 5-second answer
          // countdown before it returns with the solved badge, showing only
          // the chosen option.
          const chosen = doc.querySelector<HTMLInputElement>("input:checked")!;
          const label = chosen.nextElementSibling!.innerHTML;
          statement.textContent = "";
          setTimeout(() => {
            statement.textContent = quiz.statement;
            doc.querySelector(".choice-options")!.innerHTML =
              `<div class="choice-selected"><span><input type="radio" name="answer" value="${chosen.value}" checked/></span><span aria-hidden="true">${label}</span></div>`;
            doc
              .querySelector(".exercise-item")!
              .insertAdjacentHTML(
                "afterbegin",
                '<div class="shoumon-badge" data-testid="shoumon-badge-solved"><img class="shoumon-badge__img" alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></div>',
              );
            submit.disabled = false;
          }, 12000);
        });
        submit.onclick = () => {
          submissions++;
          document.querySelector("#counts")!.textContent =
            `Submissions: ${submissions}`;
          const correct = answered() === quiz.correct;
          frame.contentWindow!.history.replaceState(
            null,
            "",
            `${path}/exercises/${index + 1}/result`,
          );
          const outcome = `${correct ? "合格" : "不合格"} (点数 ${correct ? 1 : 0}/1)`;
          const latest = first ? `<li>前回 ${outcome}</li>` : "";
          first ||= outcome;
          doc.body.innerHTML = `<ul><li>初回 ${first}</li>${latest}</ul><p>Expected answer: ${quiz.written ? quiz.correct : Number(quiz.correct) + 2}</p>${correct ? "" : "<footer class='footer'><div class='evaluate-button'><button>再受講する</button></div></footer>"}`;
          const again = doc.querySelector("button");
          if (again)
            again.onclick = () => {
              frame.contentWindow!.history.replaceState(
                null,
                "",
                `${path}/exercises/${index + 1}`,
              );
              ask();
            };
        };
      };
      ask();
    }
  };
}
buttons.forEach((b, i) => (b.onclick = () => open(i)));
