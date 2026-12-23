import type { Note, Task } from "./schema";
export function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const japanDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
/** Study deadlines are calendar dates in Japan; other tasks use local dates. */
export function taskToday(task: Pick<Task, "id">, now = new Date()) {
  if (!task.id.startsWith("zenstudy:")) return localDate(now);
  const parts = japanDay.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function dayLabel(value: string, today = localDate()) {
  if (!value) return "No deadline";
  if (value === today) return "Today";
  const tomorrow = new Date(today + "T12:00:00");
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (value === localDate(tomorrow)) return "Tomorrow";
  return new Date(value + "T12:00:00").toLocaleDateString("en", {
    month: "short",
    day: "numeric",
  });
}
export function pendingTasks(tasks: Task[]) {
  return tasks
    .filter((t) => !t.done)
    .sort(
      (a, b) =>
        (a.due || "9999").localeCompare(b.due || "9999") ||
        a.createdAt - b.createdAt,
    );
}
export { reviewCard } from "./scheduling";
export function safeUrl(raw: string) {
  try {
    const url = new URL(raw);
    return ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : "";
  } catch {
    return "";
  }
}
export function chunks(text: string, size = 1000, overlap = 150): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const result: string[] = [];
  for (let i = 0; i < clean.length; i += size - overlap) {
    result.push(clean.slice(i, i + size));
    if (i + size >= clean.length) break;
  }
  return result;
}
export function lexicalSearch(notes: Note[], query: string): Note[] {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return notes
    .map((n) => ({
      n,
      score: terms.reduce(
        (s, t) =>
          s +
          (n.title.toLocaleLowerCase().includes(t) ? 4 : 0) +
          (n.body.toLocaleLowerCase().includes(t) ? 1 : 0) +
          (n.course.toLocaleLowerCase().includes(t) ? 2 : 0),
        0,
      ),
    }))
    .filter((x) => !terms.length || x.score > 0)
    .sort((a, b) => b.score - a.score || b.n.updatedAt - a.n.updatedAt)
    .map((x) => x.n);
}
export function calendarFile(tasks: Task[]) {
  const escape = (s: string) =>
    s
      .replace(/\r\n?/g, "\n")
      .replace(/\\/g, "\\\\")
      .replace(/\n/g, "\\n")
      .replace(/,/g, "\\,")
      .replace(/;/g, "\\;");
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Zenrich//Study planner//EN",
    "CALSCALE:GREGORIAN",
  ];
  for (const t of tasks.filter((t) => t.due && !t.done))
    lines.push(
      "BEGIN:VEVENT",
      `UID:${escape(t.id)}@zenrich.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${t.due.replace(/-/g, "")}`,
      `SUMMARY:${escape(t.title)}`,
      `DESCRIPTION:${escape(t.course)}`,
      "END:VEVENT",
    );
  lines.push("END:VCALENDAR");
  // RFC 5545 folds at 75 octets, without splitting a UTF-8 code point.
  return (
    lines
      .map((line) => {
        const folded: string[] = [];
        let part = "",
          bytes = 0;
        for (const character of line) {
          const size = new TextEncoder().encode(character).length;
          if (bytes + size > 75) {
            folded.push(part);
            part = " ";
            bytes = 1;
          }
          part += character;
          bytes += size;
        }
        folded.push(part);
        return folded.join("\r\n");
      })
      .join("\r\n") + "\r\n"
  );
}
