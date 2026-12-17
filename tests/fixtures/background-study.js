// Synthetic university DOM only. The installed production extension controls it.
const chapter = document.querySelector("#chapter"),
  material = document.querySelector("#material");
const path = "/courses/1/chapters/2";
const data = new Uint8Array(44 + 64000),
  view = new DataView(data.buffer);
const chars = (at, text) =>
  [...text].forEach((c, i) => (data[at + i] = c.charCodeAt(0)));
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
let submissions = 0;
function open(index) {
  history.replaceState(
    null,
    "",
    `${path}/${index === 1 ? "exercise" : "movie"}/${index + 1}`,
  );
  chapter.setAttribute("aria-hidden", "true");
  material.innerHTML = `<div role="dialog" aria-label="教材モーダル"><h3>${index === 1 ? "Short exercise" : "Lecture"}</h3><iframe title="教材" src="/material-frame"></iframe><button id="close">閉じる</button></div>`;
  material.querySelector("#close").onclick = () => {
    material.replaceChildren();
    chapter.removeAttribute("aria-hidden");
    history.replaceState(null, "", path);
  };
  const frame = material.querySelector("iframe");
  frame.onload = () => {
    const doc = frame.contentDocument;
    if (index !== 1) {
      doc.body.innerHTML = "<video controls></video>";
      const video = doc.querySelector("video");
      video.src = media;
      video.onended = () =>
        (document.querySelector(`#watched${index}`).textContent = "視聴済み");
    } else {
      doc.body.innerHTML = `<section class="exercise"><div class="statement">What number did the lecturer call the answer?</div><ul><li class="exercise-item"><div class="question">Choose one.</div><div class="choice-options"><label><input type="radio" name="q" value="1">3</label><label><input type="radio" name="q" value="2">4</label></div></li></ul></section><button disabled>答え合わせ</button>`;
      const submit = doc.querySelector("button");
      doc.addEventListener("change", () => (submit.disabled = false));
      submit.onclick = () => {
        submissions++;
        document.querySelector("#counts").textContent =
          `Submissions: ${submissions}`;
        const passed = doc.querySelector("input:checked")?.value === "2";
        frame.contentWindow.history.replaceState(
          null,
          "",
          `${path}/exercises/2/result`,
        );
        doc.body.innerHTML = `<ul><li>初回 ${passed ? "合格" : "不合格"} (点数 ${passed ? 1 : 0}/1)</li></ul>`;
        if (passed) document.querySelector("#passed").textContent = "合格";
      };
    }
  };
}
chapter
  .querySelectorAll("button")
  .forEach((button, index) => (button.onclick = () => open(index)));
