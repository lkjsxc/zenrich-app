// One short line per lookup the assistant makes, in the student's terms.
import type { ToolStep, Turn } from "../../ai/assistant-session";
import type { ChatNote } from "../../ai/chat";
import { linesOf } from "../../ai/citations";

export type Range = { noteId: string; startLine: number; endLine: number };
export type Line = {
  text: string;
  /** Material ranges the lookup returned, merged per page. */
  ranges: Range[];
  failed: boolean;
};

const lines = (a: number, b: number) => (a === b ? `L${a}` : `L${a}–L${b}`);
const quote = (s: unknown) =>
  `“${String(s ?? "").slice(0, 60)}${String(s ?? "").length > 60 ? "…" : ""}”`;

const failures: Record<string, string> = {
  duplicate_call: "Skipped a repeated lookup",
  unknown_material: "Asked for a page that is not in scope",
  invalid_range: "Asked for lines past the end of a page",
  invalid_arguments: "Ignored a malformed lookup",
  invalid_tool_call: "Ignored a malformed lookup",
  invalid_pattern: "Ignored an unsupported search pattern",
  unknown_tool: "Ignored an unknown tool",
};

/** Consecutive or overlapping line ranges of the same page become one. */
export function merge(ranges: readonly Range[]) {
  const out: Range[] = [];
  for (const r of [...ranges].sort(
    (a, b) => a.noteId.localeCompare(b.noteId) || a.startLine - b.startLine,
  )) {
    const last = out.at(-1);
    if (last && last.noteId === r.noteId && r.startLine <= last.endLine + 1)
      last.endLine = Math.max(last.endLine, r.endLine);
    else out.push({ ...r });
  }
  return out;
}

export function describe(
  step: ToolStep,
  notes: ReadonlyMap<string, ChatNote>,
  focusLabel?: string,
): Line {
  const args = (step.call.args ?? {}) as Record<string, unknown>;
  const title = (id: unknown) =>
    (typeof id === "string" && notes.get(id)?.title) || "a page";
  const r = step.result;
  const done = !!r;
  const ranges = r ? merge(r.ranges) : [];
  if (r?.error)
    return {
      text: failures[r.error] ?? "A lookup failed",
      ranges: [],
      failed: true,
    };
  const span = (fallback = "") => {
    const first = ranges[0];
    return first ? ` · ${lines(first.startLine, first.endLine)}` : fallback;
  };
  const more = r?.truncated ? " (more lines available)" : "";
  switch (step.call.name) {
    case "list_materials": {
      const count = r ? r.text.split("\n").filter(Boolean).length : 0;
      const where = args.course ? ` in ${String(args.course)}` : "";
      return {
        text: done
          ? `Listed ${count} ${count === 1 ? "page" : "pages"}${where}${more}`
          : `Listing pages${where}`,
        ranges: [],
        failed: false,
      };
    }
    case "search_materials": {
      const where = args.noteId ? ` in ${title(args.noteId)}` : "";
      const q = quote(args.query);
      if (!done)
        return {
          text: `Searching for ${q}${where}`,
          ranges: [],
          failed: false,
        };
      const hits = r!.ranges.length;
      return {
        text: hits
          ? `Found ${hits}${r!.truncated ? "+" : ""} ${hits === 1 ? "match" : "matches"} for ${q}${where}`
          : `No matches for ${q}${where}`,
        ranges,
        failed: false,
      };
    }
    case "read_material": {
      const name = title(args.noteId);
      const asked =
        typeof args.startLine === "number"
          ? ` · ${lines(args.startLine, typeof args.endLine === "number" ? args.endLine : args.startLine + 79)}`
          : "";
      return {
        text: done
          ? `Read ${name}${span(asked)}${more}`
          : `Reading ${name}${asked}`,
        ranges,
        failed: false,
      };
    }
    case "get_open_page": {
      if (!done)
        return {
          text: "Checking the open lecture",
          ranges: [],
          failed: false,
        };
      const first = ranges[0];
      return {
        text: first
          ? `Read the open lecture · ${notes.get(first.noteId)?.title ?? focusLabel ?? "Study"}${span()}${more}`
          : "No collected lecture is open",
        ranges,
        failed: false,
      };
    }
  }
  return {
    text: done ? `Used ${step.call.name}` : `Using ${step.call.name}`,
    ranges,
    failed: false,
  };
}

/** For the collapsed summary: "4 lookups · read 講演, 資料". */
export function summarize(
  steps: readonly ToolStep[],
  notes: ReadonlyMap<string, ChatNote>,
) {
  const read = new Set<string>();
  for (const s of steps)
    for (const r of s.result?.ranges ?? []) read.add(r.noteId);
  const titles = [...read].map((id) => notes.get(id)?.title ?? "a page");
  const head = `${steps.length} ${steps.length === 1 ? "lookup" : "lookups"}`;
  if (!titles.length) return head;
  const shown = titles.slice(0, 3).join(", ");
  return `${head} · read ${shown}${titles.length > 3 ? ` and ${titles.length - 3} more` : ""}`;
}

/** Which added files the AI got only a part of, or nothing. */
export function partlyRead(
  files: Turn["files"],
  steps: readonly ToolStep[],
  notes: ReadonlyMap<string, ChatNote>,
) {
  return files.flatMap(({ id, name }) => {
    const note = notes.get(id);
    if (!note) return [];
    const total = linesOf(note.body).length;
    const results = steps.flatMap((s) =>
      s.result?.ranges.some((r) => r.noteId === id) ? [s.result] : [],
    );
    if (!results.length)
      return [`${name} was not read: there was no room left for it.`];
    const read = merge(
      results.flatMap((r) => r.ranges.filter((x) => x.noteId === id)),
    ).reduce((n, r) => n + r.endLine - r.startLine + 1, 0);
    if (read < total)
      return [
        `The assistant read ${read.toLocaleString()} of ${total.toLocaleString()} lines of ${name}.`,
      ];
    // One long line can be cut in the middle, unless a later read had room.
    const cut = results.some(
      ({ cut }) =>
        cut &&
        !results.some(
          (r) =>
            r.cut !== cut &&
            r.ranges.some(
              (x) => x.noteId === id && x.startLine <= cut && cut <= x.endLine,
            ),
        ),
    );
    return cut ? [`The assistant read only a part of ${name}.`] : [];
  });
}

export { lines as lineLabel };
