import { describe, expect, it } from "vitest";
import { courseOptions } from "../src/study/course-labels";

describe("course selection", () => {
  const courses = [
    { id: "1", title: "英文読解 · スタンダード", group: "2026年度" },
    { id: "2", title: "英文読解 · スタンダード", group: "2025年度" },
    { id: "3", title: "英文読解 · スタンダード", group: "2025年度" },
    { id: "4", title: "英文読解 · スタンダード" },
    { id: "5", title: "文化人類学" },
  ];

  it("uses the term when available and IDs where names still collide", () => {
    expect(courseOptions(courses).map((c) => c.label)).toEqual([
      "英文読解 · スタンダード · 2026年度",
      "英文読解 · スタンダード · 2025年度 · ID 2",
      "英文読解 · スタンダード · 2025年度 · ID 3",
      "英文読解 · スタンダード · ID 4",
      "文化人類学",
    ]);
  });

  it("filters without losing the labels that distinguish full results", () => {
    expect(courseOptions(courses, "2026").map((c) => c.id)).toEqual(["1"]);
    expect(courseOptions(courses, "ID 3").map((c) => c.label)).toEqual([
      "英文読解 · スタンダード · 2025年度 · ID 3",
    ]);
    expect(courseOptions(courses, "文化").map((c) => c.id)).toEqual(["5"]);
    expect(courseOptions(courses, "missing")).toEqual([]);
  });
});
