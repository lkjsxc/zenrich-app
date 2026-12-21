import { describe, expect, it } from "vitest";
import { grams } from "../src/ai/chat";
import { studyPlace } from "../src/ai/useChatFocus";

describe("chat focus and search terms", () => {
  it("reads the course and chapter from a Study address", () => {
    expect(
      studyPlace("https://www.nnn.ed.nico/courses/12/chapters/34/movie/5"),
    ).toEqual({ course: "12", chapter: "34" });
    expect(studyPlace("https://www.nnn.ed.nico/home")).toBeUndefined();
  });
  it("splits Japanese into bigrams and drops common English words", () => {
    expect([...grams("質量の単位 and the kilogram")]).toEqual([
      "質量",
      "量の",
      "の単",
      "単位",
      "kilogram",
    ]);
  });
});
