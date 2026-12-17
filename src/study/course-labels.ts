import type { StudyCourse } from "./catalog";

/** Keep course names concise, but distinguish different courses with the same name. */
export function courseOptions(courses: StudyCourse[], query = "") {
  const titleCounts = new Map<string, number>();
  const groupCounts = new Map<string, number>();
  for (const course of courses) {
    titleCounts.set(course.title, (titleCounts.get(course.title) ?? 0) + 1);
    const key = `${course.title}\0${course.group?.trim() ?? ""}`;
    groupCounts.set(key, (groupCounts.get(key) ?? 0) + 1);
  }
  const term = query.trim().toLocaleLowerCase();
  return courses.flatMap((course) => {
    const group = course.group?.trim();
    const duplicate = (titleCounts.get(course.title) ?? 0) > 1;
    const sameGroup = groupCounts.get(`${course.title}\0${group ?? ""}`) ?? 0;
    const suffix = duplicate
      ? group
        ? sameGroup > 1 ? `${group} · ID ${course.id}` : group
        : `ID ${course.id}`
      : "";
    const label = suffix ? `${course.title} · ${suffix}` : course.title;
    return !term || `${label} ${course.id}`.toLocaleLowerCase().includes(term)
      ? [{ ...course, label }]
      : [];
  });
}
