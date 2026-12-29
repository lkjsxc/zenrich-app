import { expect, it } from "vitest";
import { placeAt, type Hit } from "../src/search";
import { arrange, excerpt, place, sharesWords } from "../src/ui/search-text";

const hit = (o: Partial<Hit>): Hit => ({
  id: o.text ?? "x",
  noteId: "n",
  title: "Lecture",
  course: "",
  kind: "transcript",
  start: 0,
  end: 0,
  text: "",
  marks: [],
  by: "words",
  score: 1,
  ...o,
});
const flat = (h: Partial<Hit>, q: string) =>
  excerpt(hit(h), q)
    .pieces.map((p) => (p.mark ? `<${p.text}>` : p.text))
    .join("");

it("shows readable text around the match, without cue times", () => {
  const text =
    "[00:10–00:20] 前置きの話が続きます。\n[00:20–00:31] ここで参与観察とは何かを説明します。";
  expect(flat({ text }, "参与観察")).toBe(
    "前置きの話が続きます。 ここで<参与観察>とは何かを説明します。",
  );
  expect(flat({ text: "Culture is Learned" }, "learned")).toBe(
    "Culture is <Learned>",
  );
  const long = "あ".repeat(300) + "。参与観察の歴史" + "い".repeat(300);
  expect(flat({ text: long }, "参与観察")).toMatch(/^….*<参与観察>の歴史い+…$/);
});

it("marks the words of a question when the whole of it is not there", () => {
  expect(flat({ text: "観察では記録が大切です" }, "観察の記録はなぜ？")).toBe(
    "<観察>では<記録>が大切です",
  );
});

it("names the place as a time or a page", () => {
  expect(place({ startSeconds: 754 })).toBe("12:34");
  expect(place({ page: 3 })).toBe("p. 3");
  expect(place({})).toBe("");
});

it("does not take one common word of a long question for a match", () => {
  const q = "fieldwork consent interview recording";
  expect(sharesWords(hit({ text: "the interview was long" }), q)).toBe(false);
  expect(sharesWords(hit({ text: "consent before interview" }), q)).toBe(true);
  expect(sharesWords(hit({ title: "Fieldwork" }), "fieldwork")).toBe(true);
});

it("keeps word matches where they were and puts later ones below", () => {
  const a = hit({ id: "a", noteId: "1", text: "consent", marks: [[0, 7]] });
  const b = hit({ id: "b", noteId: "2", text: "consent", marks: [[0, 7]] });
  const near = hit({ id: "c", noteId: "3", text: "agreement", by: "meaning" });
  const both = { ...b, by: "both" as const };
  const r = arrange([a, b], [near, both, a], "consent");
  expect(r.words.map((p) => p.noteId)).toEqual(["1", "2"]);
  expect(r.meaning.map((p) => p.noteId)).toEqual(["3"]);
});

it("gives the time, the jump and the shading of the words it shows", () => {
  const lines = Array.from({ length: 20 }, (_, i) => {
    const t = (s: number) =>
      `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    const said =
      i === 15 ? "録音の前に、相手の承諾を得ます。" : "約束について考えます。";
    return `[${t(i * 9)}–${t(i * 9 + 9)}] ${said}`;
  });
  const body = lines.join("\n");
  const { spot, pieces } = excerpt({ text: body }, "録音の同意");
  expect(body.slice(spot!.start, spot!.end)).toMatch(/^録音/);
  expect(pieces.some((p) => p.mark && p.text === "録音")).toBe(true);
  expect(place(placeAt({ kind: "transcript", body }, spot!.start))).toBe(
    "2:15",
  );
});

it("goes to the place where most of the searched words meet", () => {
  const text = `consent is a word. ${"filler text ".repeat(20)}Then recording needs consent from everyone.`;
  const { spot } = excerpt({ text }, "recording consent");
  expect(text.slice(spot!.start, spot!.end)).toBe("recording needs consent");
});

it("knows the page of a document, also right at its heading", () => {
  const body = "## Page 1\nIntro\n\n## Page 12\nConsent matters";
  const at = (s: string) =>
    placeAt({ kind: "document", body }, body.indexOf(s)).page;
  expect([at("Intro"), at("## Page 12"), at("Consent")]).toEqual([1, 12, 12]);
  expect(flat({ text: body.slice(17) }, "matters")).toBe("Consent <matters>");
  expect(
    flat({ text: "## Page 2\nInformed consent\nPeople agree." }, "agree"),
  ).toBe("Informed consent — People <agree>.");
});
