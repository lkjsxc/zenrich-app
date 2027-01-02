import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { db, newNote } from "../src/core/db";
import {
  indexStatus,
  pause,
  placeAt,
  resume,
  search,
  rebuild,
} from "../src/search";
import { excerpt, place } from "../src/ui/search-text";
import { StudyTools } from "../src/ai/agent/materials";

const embed = vi.hoisted(() =>
  vi.fn(async (texts: string[]) =>
    texts.map((t) => (/速さ|speed/i.test(t) ? [1, 0] : [0, 1])),
  ),
);
vi.mock("../src/ai/local", () => ({
  prepareEmbeddings: vi.fn(),
  embedLocal: embed,
}));
afterEach(async () => {
  pause();
  await db.delete();
  await db.open();
  embed.mockClear();
});
async function collect<T>(source: AsyncIterable<T>) {
  const out: T[] = [];
  for await (const batch of source) out.push(batch);
  return out;
}
const signal = new AbortController().signal;
it("returns words before meaning, searches across languages and maps back to the transcript", async () => {
  const a = newNote({
    title: "motion",
    body: "[01:05–01:30] speed is distance divided by time.",
    kind: "transcript",
    course: "A",
  });
  const b = newNote({ title: "noise", body: "speed", course: "B" });
  const archived = newNote({ ...b, id: "archived", archivedAt: 1 });
  await db.notes.bulkPut([a, b, archived]);
  const off = await collect(search("speed", { course: "A" }));
  expect(off).toHaveLength(1);
  expect(off[0][0]).toMatchObject({
    noteId: a.id,
    by: "words",
    startSeconds: 65,
  });
  expect(embed).not.toHaveBeenCalled();
  await resume();
  expect(indexStatus()).toMatchObject({ at: "ready", done: 2, total: 2 });
  expect(await db.vectors.count()).toBe(2);
  const results = await collect(search("速さ", { course: "A" }));
  expect(results[0]).toEqual([]);
  expect(results[1]).toHaveLength(1);
  expect(results[1][0]).toMatchObject({
    noteId: a.id,
    by: "meaning",
    start: 0,
    end: a.body.length,
  });
  const both = await collect(search("speed", { kinds: ["transcript"] }));
  expect(both[1][0].by).toBe("both");
  expect(both[1][0].marks).toEqual([[14, 19]]);
  const tools = new StudyTools({ notes: [a] }, new Map(), false);
  const match = await tools.execute(
    "search_materials",
    { query: "速さ" },
    signal,
  );
  expect(match.ranges[0]).toMatchObject({ noteId: a.id, startLine: 1 });
  const hidden = new StudyTools({ notes: [b] }, new Map(), false);
  expect(
    (await hidden.execute("search_materials", { query: "速さ" }, signal)).text,
  ).not.toContain("distance");
  pause();
  await db.notes.update(a.id, { body: "another topic" });
  await resume();
  const after = await collect(search("速さ", { course: "A" }));
  expect(after.at(-1)).toEqual([]);
  await db.notes.delete(b.id);
  await rebuild();
  expect(await db.vectors.count()).toBe(1);
});

it("finds a word on every page that has it, however often one page says it", async () => {
  const often = newNote({ title: "a", body: "speed limit\n".repeat(4000) });
  const once = Array.from({ length: 80 }, (_, i) =>
    newNote({ title: `page ${i}`, body: `Lecture ${i} mentions speed once.` }),
  );
  await db.notes.bulkPut([often, ...once]);
  const [hits] = await collect(search("speed"));
  expect(new Set(hits.map((h) => h.noteId)).size).toBe(81);
});

it.each([
  ["Insufficient disk space for local AI.", "disk"],
  ["Local AI download verification failed.", "verification"],
  ["Local AI download failed.", "download"],
])("reports embedding bytes and the cause of %s", async (error, code) => {
  const { prepareEmbeddings } = await import("../src/ai/local");
  let partial;
  vi.mocked(prepareEmbeddings).mockImplementationOnce(
    async (_signal, progress) => {
      progress?.({
        asset: "model",
        state: "downloading",
        bytes: 135,
        total: 639150592,
        model: "embedding",
      });
      partial = indexStatus();
      throw new Error(error);
    },
  );
  await resume();
  expect(partial).toMatchObject({
    at: "downloading",
    downloaded: 135,
    modelBytes: 639150592,
  });
  expect(indexStatus()).toMatchObject({ at: "failed", code });
});

it.each([
  ["AI", "ＡＩ", "AI"],
  ["가AI", "ㄱㅏAI", "가ai"],
  ["データ", "ﾃﾞｰﾀ", "データ"],
  ["office", "oﬃce", "ｏｆｆｉｃｅ"],
  ["Café", "Cafe\u0301", "CAFÉ"],
])(
  "keeps the place of %s when an edit writes it as %s",
  async (a, b, query) => {
    const text = (word: string) =>
      `[01:05–01:30] first ﾃﾞ topic\n[02:10–02:30] about ${word} here`;
    const note = newNote({ title: "x", body: text(a), kind: "transcript" });
    for (const word of [a, b]) {
      const body = text(word);
      await db.notes.put({ ...note, body });
      const [[hit]] = await collect(search(query));
      expect(hit.marks.map(([s, e]) => hit.text.slice(s, e))).toEqual([word]);
      expect(hit.startSeconds).toBe(130);
      const { pieces, spot } = excerpt(hit, query);
      expect(pieces.filter((p) => p.mark).map((p) => p.text)).toEqual([word]);
      const at = hit.start + spot!.start;
      expect(body.slice(at, hit.start + spot!.end)).toBe(word);
      expect(place(placeAt({ kind: "transcript", body }, at))).toBe("2:10");
    }
  },
);
