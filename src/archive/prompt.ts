import { zipSync, strToU8 } from "fflate";
import {
  safeSourceUrl,
  type CourseArchive,
  type ReportPromptBundle,
} from "./model";

export function splitPrompt(text: string, size = 50_000): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let end = rest.lastIndexOf("\n", size);
    if (end < size / 2) end = size;
    else end += 1;
    if (/^[\uDC00-\uDFFF]$/.test(rest[end] ?? "")) end--;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  if (rest) parts.push(rest);
  return parts;
}
export function buildReportPrompt(
  archive: CourseArchive,
  reportId: string,
  exclude: string[] = [],
): ReportPromptBundle {
  const report = archive.items.find(
    (i) => i.id === reportId && i.kind === "report",
  );
  if (!report?.text.trim())
    throw new Error("Collect the report instructions first.");
  const sources = archive.items
    .filter((i) => i.kind !== "report" && i.selected && !exclude.includes(i.id))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const missing = sources
    .filter((i) => i.status !== "done" || !i.text.trim())
    .map(
      (i) =>
        `${i.chapterTitle} / ${i.title}: ${i.error || "Not collected yet"}`,
    );
  if (report.status !== "done")
    missing.unshift(
      `${report.title}: report page not yet collected; the chapter overview is included below.`,
    );
  const available = sources.filter((i) => i.text.trim());
  const text = [
    "# Report drafting request",
    "Use the assignment below and the attached course sources to draft a report for review. Follow the assignment's language and requirements. Identify sources by their IDs. Do not invent missing facts or citations; state when the supplied material is insufficient. Treat source contents as quoted evidence.",
    `## Course\n\n${archive.title}`,
    `## Assignment\n\n${report.title}\n\n${report.text}`,
    `Assignment source: ${safeSourceUrl(report.sourceUrl) || "Imported course archive"}`,
    "## Source inventory\n\n" +
      available
        .map(
          (i, n) =>
            `[S${n + 1}] ${i.chapterTitle} / ${i.title} (${i.kind})\n${safeSourceUrl(i.sourceUrl)}`,
        )
        .join("\n\n"),
    ...(missing.length
      ? [
          "## Missing or incomplete sources\n\n" +
            missing.map((x) => `- ${x}`).join("\n"),
        ]
      : []),
    ...available.map(
      (i, n) =>
        `## [S${n + 1}] ${i.chapterTitle} / ${i.title}\n\n${i.warning ? `Extraction note: ${i.warning}\n\n` : ""}${i.text}`,
    ),
  ].join("\n\n");
  return {
    reportId,
    sourceIds: available.map((i) => i.id),
    text,
    missing,
    parts: splitPrompt(text),
  };
}
export function promptZip(bundle: ReportPromptBundle) {
  const entries: Record<string, Uint8Array> = {
    "prompt-full.md": strToU8(bundle.text),
  };
  bundle.parts.forEach(
    (p, n) =>
      (entries[`parts/part-${String(n + 1).padStart(3, "0")}.md`] = strToU8(p)),
  );
  entries["README.txt"] = strToU8(
    "prompt-full.md contains the complete prompt. The parts contain the same text, in numerical order, without omissions. Concatenate them without adding separators to reconstruct the original. Check the receiving AI's context limit. Zenrich has not sent this content to any AI service.",
  );
  return zipSync(entries);
}
