import { z } from "zod";
import { grams, type ChatFocus, type ChatNote } from "../chat";
import { HIT_CHARS, linesOf, type Material, type Evidence } from "../citations";

export type Library = {
  notes: readonly (ChatNote & { archivedAt?: number })[];
  pinned?: readonly string[];
  focus?: ChatFocus;
};

const line = z.int().min(1).max(2_000_001);
const noteId = z.string().min(1).max(120);
const slice = { startLine: line.optional(), endLine: line.optional() };
const tools = {
  list_materials: {
    description:
      "List available materials and their line counts. Offset is zero-based.",
    schema: z.strictObject({
      offset: z.int().min(0).max(10000).optional(),
      course: z.string().max(200).optional(),
    }),
  },
  search_materials: {
    description:
      "Find matching lines by keyword or Japanese bigrams. Optional regex supports anchors, classes, alternatives and one bounded .* wildcard.",
    schema: z.strictObject({
      query: z.string().trim().min(1).max(160),
      regex: z.boolean().optional(),
      noteId: noteId.optional(),
    }),
  },
  read_material: {
    description:
      "Read a material's lines, 1-based and inclusive. Use the exact noteId from a result.",
    schema: z.strictObject({ noteId, ...slice }),
  },
  get_open_page: {
    description:
      "Inspect the open Study lecture and a line range in its first or specified material.",
    schema: z.strictObject({ noteId: noteId.optional(), ...slice }),
  },
};

export type ToolName = keyof typeof tools;
export const definitions = Object.entries(tools).map(
  ([name, { description, schema }]) => {
    const { $schema, ...parameters } = z.toJSONSchema(schema, {
      target: "draft-7",
    });
    return { name, description, parameters };
  },
);

export type ToolResult = {
  text: string;
  ranges: Evidence[];
  truncated: boolean;
  error?: string;
};

// Keep model-supplied patterns out of the backtracking engine unless their
// worst-case expansion is bounded. No groups, backreferences or nested repeats.
function pattern(query: string) {
  const parts = query.split(".*");
  if (parts.length > 2 || parts.some((p) => /[()*+?{}]|\\[0-9k]|\\$/.test(p)))
    return;
  try {
    return new RegExp(parts.join(".{0,80}"), "iu");
  } catch {
    return;
  }
}

const normalize = (s: string) => s.normalize("NFKC").toLowerCase();
type Hit = { material: Material; index: number; offset: number; score: number };

async function search(
  materials: Material[],
  query: string,
  regex: boolean,
  signal: AbortSignal,
  fast: boolean,
) {
  const re = regex ? pattern(query) : undefined;
  if (regex && !re) return;
  const needle = normalize(query);
  const terms = [...grams(query)];
  const hits: Hit[] = [];
  let truncated = false;
  let scanned = 0,
    checkpoint = 0;
  for (const material of materials) {
    const title = !regex && normalize(material.note.title).includes(needle);
    for (const [index, text] of material.lines.entries()) {
      // Search long transcripts in overlapping windows to find interior matches.
      let best: Hit | undefined;
      for (let i = 0; i < Math.max(1, text.length); i += 1800) {
        if (scanned >= checkpoint) {
          if (checkpoint)
            await new Promise((resolve) => setTimeout(resolve, 0));
          signal.throwIfAborted();
          checkpoint = scanned + 100_000;
        }
        if (fast && scanned >= 1_000_000) return { hits, truncated: true };
        const chunk = re ? text : text.slice(i, i + 2048);
        scanned += chunk.length + 16;
        const value = re ? chunk : normalize(chunk);
        const pos = re ? value.search(re) : value.indexOf(needle);
        let score = pos >= 0 ? 2 : title && index === 0 ? 0.1 : 0;
        let offset = Math.max(0, pos);
        if (!re && pos < 0 && terms.length) {
          let count = 0;
          for (const term of terms) {
            const match = value.indexOf(term);
            if (match >= 0) {
              if (!count) offset = match;
              count++;
            }
          }
          if (count >= 2 || count / terms.length >= 0.12)
            score = Math.max(score, count / terms.length);
        }
        if (score && (!best || score > best.score))
          best = { material, index, offset: i + offset, score };
        if (re || score === 2 || i + 2048 >= text.length) break;
      }
      if (best) {
        hits.push(best);
        hits.sort((a, b) => b.score - a.score);
        if (hits.length > 12) {
          hits.pop();
          truncated = true;
        }
      }
    }
  }
  return { hits, truncated };
}

export class StudyTools {
  readonly materials: Material[];
  private pinned: Set<string>;
  private open: Set<string>;
  private focus?: ChatFocus;
  constructor(library: Library, labels = new Map<string, string>()) {
    this.pinned = new Set(library.pinned);
    this.focus = library.focus && {
      ...library.focus,
      noteIds: [...library.focus.noteIds],
    };
    this.open = new Set(library.focus?.noteIds);
    this.materials = library.notes
      .filter((n) => !n.archivedAt)
      .map((original) => {
        const note = { ...original };
        // Large archives need only the requested line tables on the fast path.
        let lines: string[] | undefined;
        if (!labels.has(note.id)) labels.set(note.id, `S${labels.size + 1}`);
        return {
          note,
          ref: labels.get(note.id)!,
          get lines() {
            return (lines ??= linesOf(note.body));
          },
        };
      });
  }

  get hasFocus() {
    return !!this.focus;
  }
  get pinnedIds() {
    return [...this.pinned];
  }
  private header({ note, ref, lines }: Material) {
    return JSON.stringify({
      ref,
      noteId: note.id,
      course: note.course,
      title: note.title,
      lineCount: lines.length,
      pinned: this.pinned.has(note.id),
      open: this.open.has(note.id),
    });
  }

  async execute(
    name: string,
    input: unknown,
    signal: AbortSignal,
    limit = 4000,
    fast = false,
  ): Promise<ToolResult> {
    signal.throwIfAborted();
    const cap = Number.isFinite(limit)
      ? Math.max(0, Math.min(6000, Math.floor(limit)))
      : 0;
    const result: ToolResult = { text: "", ranges: [], truncated: false };
    const fail = (error: string) => ({
      ...result,
      error,
      text: error.slice(0, cap),
    });
    const append = (text: string) => {
      if (result.text.length + text.length > cap) {
        result.truncated = true;
        return false;
      }
      result.text += text;
      return true;
    };
    if (!Object.hasOwn(tools, name)) return fail("unknown_tool");
    const parsed = tools[name as ToolName].schema.safeParse(input);
    if (!parsed.success) return fail("invalid_arguments");
    const args = parsed.data;
    const id = "noteId" in args ? args.noteId : undefined;
    const materials = id
      ? this.materials.filter((m) => m.note.id === id)
      : this.materials;
    if (id && !materials.length) return fail("unknown_material");

    if (name === "list_materials") {
      const course = "course" in args ? args.course : undefined;
      const offset = "offset" in args ? args.offset : 0;
      for (const m of materials
        .filter((m) => !course || m.note.course === course)
        .slice(offset)) {
        if (!append(this.header(m) + "\n")) break;
      }
      return result;
    }
    if ("query" in args) {
      const matches = await search(
        materials,
        args.query,
        !!args.regex,
        signal,
        fast,
      );
      if (!matches) return fail("invalid_pattern");
      result.truncated = matches.truncated;
      for (const { material, index, offset } of matches.hits) {
        const line = material.lines[index];
        const begin = Math.max(0, offset - 80);
        const excerpt =
          (begin ? "…" : "") +
          line.slice(begin, begin + HIT_CHARS) +
          (line.length > begin + HIT_CHARS ? "…" : "");
        const n = index + 1;
        if (!append(this.header(material) + `\nL${n}: ${excerpt}\n`)) break;
        result.ranges.push({
          noteId: material.note.id,
          startLine: n,
          endLine: n,
          ...(begin ? { offset: begin } : {}),
        });
      }
      return result;
    }
    const open = name === "get_open_page";
    if (
      open &&
      !append(JSON.stringify({ label: this.focus?.label ?? null }) + "\n")
    )
      return result;
    const target = id
      ? materials[0]
      : this.focus?.noteIds
          .map((key) => materials.find((m) => m.note.id === key))
          .find(Boolean);
    if (!target || (open && !this.open.has(target.note.id)))
      return open && !id ? result : fail("unknown_material");
    const startLine = ("startLine" in args && args.startLine) || 1;
    const last =
      ("endLine" in args && args.endLine) ||
      Math.min(startLine + 79, target.lines.length);
    if (startLine > target.lines.length || last < startLine)
      return fail("invalid_range");
    if (!append(this.header(target) + "\n")) return result;
    let endLine = startLine - 1;
    for (let n = startLine; n <= Math.min(last, target.lines.length); n++) {
      const prefix = `L${n}: `,
        value = target.lines[n - 1];
      const room = cap - result.text.length - prefix.length - 1;
      if (room < 1) {
        result.truncated = true;
        break;
      }
      const partial = value.length > room;
      append(
        prefix + (partial ? value.slice(0, room - 1) + "…" : value) + "\n",
      );
      endLine = n;
      if (partial) {
        result.truncated = true;
        break;
      }
    }
    if (endLine >= startLine)
      result.ranges.push({ noteId: target.note.id, startLine, endLine });
    result.truncated ||= endLine < last;
    return result;
  }
}
