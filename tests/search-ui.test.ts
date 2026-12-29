import { expect, it } from "vitest";
import type { Hit } from "../src/search";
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
    .map((p) => (p.mark ? `<${p.text}>` : p.text))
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
