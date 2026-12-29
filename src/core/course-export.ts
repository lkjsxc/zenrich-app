import { strToU8, zipSync } from "fflate";
import { db } from "./db";
import type { Card, Media, Note, Task } from "./schema";
import { localDate } from "./domain";
import {
  safeSourceUrl,
  type ArchiveItem,
  type CourseArchive,
} from "../archive/model";
import type { QuizLog } from "../study/quiz-log";
import { choiceLabel } from "../ai/study";

/** Everything Zenrich holds for one course, under the course's name. */
export type CourseData = {
  title: string;
  archives: CourseArchive[];
  quizzes: QuizLog[];
  notes: Note[];
  cards: Card[];
  tasks: Task[];
  media: Media[];
};
export type FileKind = "original" | "audio" | "video";
/** A file kept by the local helper, by its place in the archive folder. */
export type HeldFile = {
  folder: string;
  file: string;
  kind: FileKind;
  /** Its name in the zip, without an extension. */
  name: string;
};
export type CourseExport = {
  texts: { name: string; text: string }[];
  /** Imported recordings, which live in this workspace. */
  media: { name: string; blob: Blob }[];
  held: HeldFile[];
};

const OTHER = "No course";

/** All courses with something to export, by name. */
export async function readCourses(): Promise<CourseData[]> {
  const [archives, quizzes, notes, cards, tasks, media] = await db.transaction(
    "r",
    [db.courseArchives, db.quizLogs, db.notes, db.cards, db.tasks, db.media],
    () =>
      Promise.all([
        db.courseArchives.toArray(),
        db.quizLogs.toArray(),
        db.notes.toArray(),
        db.cards.toArray(),
        db.tasks.toArray(),
        db.media.toArray(),
      ]),
  );
  const courses = new Map<string, CourseData>();
  const at = (title: string) => {
    const key = title.trim() || OTHER;
    let course = courses.get(key);
    if (!course)
      courses.set(
        key,
        (course = {
          title: key,
          archives: [],
          quizzes: [],
          notes: [],
          cards: [],
          tasks: [],
          media: [],
        }),
      );
    return course;
  };
  const byId = new Map(archives.map((a) => [a.courseId, a.title]));
  for (const a of archives) at(a.title).archives.push(a);
  for (const q of quizzes) at(byId.get(q.courseId) ?? q.course).quizzes.push(q);
  // A collected material and its Library page are one text.
  const collected = new Map(
    archives.flatMap((a) =>
      a.items.flatMap((i) => (i.noteId ? [[i.noteId, a.title]] : [])),
    ) as [string, string][],
  );
  for (const n of notes) at(collected.get(n.id) ?? n.course).notes.push(n);
  for (const c of cards) at(c.course).cards.push(c);
  for (const t of tasks) at(t.course).tasks.push(t);
  const files = new Map(media.map((m) => [m.id, m]));
  for (const c of courses.values())
    c.media = c.notes.flatMap((n) => files.get(n.mediaId ?? "") ?? []);
  return [...courses.values()].sort(
    (a, b) =>
      Number(a.title === OTHER) - Number(b.title === OTHER) ||
      a.title.localeCompare(b.title, "ja"),
  );
}

/** What a course holds, in words: "12 transcripts · 30 materials · 4 tests". */
export function courseSummary(c: CourseData) {
  const items = c.archives.flatMap((a) => a.items).filter((i) => i.text.trim());
  const own = c.notes.filter(
    (n) => !c.archives.some((a) => a.items.some((i) => i.noteId === n.id)),
  );
  const count = (n: number, one: string, many = one + "s") =>
    n ? [`${n.toLocaleString()} ${n === 1 ? one : many}`] : [];
  return [
    ...count(items.filter((i) => i.kind === "audio").length, "transcript"),
    ...count(items.filter((i) => i.kind !== "audio").length, "material"),
    ...count(c.quizzes.length, "confirmation test"),
    ...count(own.length, "Library page"),
    ...count(c.cards.length, "review card"),
    ...count(c.tasks.length, "deadline"),
  ].join(" · ");
}

const bytes = (s: string) => new TextEncoder().encode(s).length;
/** A name Windows, macOS and Linux all accept, cut to `max` UTF-8 bytes. */
export function safeName(value: string, max = 120) {
  let name = value
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...name];
  while (bytes(chars.join("")) > max) chars.pop();
  name = chars
    .join("")
    .replace(/[. ]+$/, "")
    .replace(/^\.+/, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) name = "_" + name;
  return name || "Untitled";
}
/** Give each name in one folder once; case does not tell files apart. */
function names() {
  const used = new Set<string>();
  return (name: string) => {
    let unique = name;
    for (let n = 2; used.has(unique.toLowerCase()); n++)
      unique = `${name} (${n})`;
    used.add(unique.toLowerCase());
    return unique;
  };
}
const two = (n: number) => String(n).padStart(2, "0");
const day = (ms: number) => localDate(new Date(ms));
const KIND = { audio: "transcript", document: "material", report: "report" };
const BASIS = {
  unsure: "The AI was not sure of this answer.",
  excerpts: "The AI saw only the related parts of the lecture.",
  guess: "Zenrich picked this answer; the AI gave none.",
};

/** One test as text: its questions, the answers sent and Study's results. */
export function quizMarkdown(log: QuizLog) {
  const { quiz, tries } = log;
  const last = tries.at(-1);
  const said = (passed?: boolean) =>
    passed ? "passed" : passed === false ? "not passed" : "result not seen";
  // Each try is read against the test as it was shown then. A choice gets a
  // number only while its place in the list above is still the same.
  const answerTo = (
    q: QuizLog["quiz"]["questions"][number],
    t: QuizLog["tries"][number],
  ) => {
    const was = t.quiz.questions;
    const same = (x: typeof q) =>
      x.text === q.text &&
      [...x.options].sort().join("\n") === [...q.options].sort().join("\n");
    const then =
      was.find((x) => x.id === q.id && same(x)) ??
      was.find(same) ??
      was.find((x) => x.id === q.id);
    const a = t.answer.answers.find((x) => x.id === then?.id);
    if (!a || !then) return "no answer";
    return (
      a.choices
        .map((n) => {
          const option = then.options[n - 1] ?? "";
          const label = choiceLabel(option);
          return option === q.options[n - 1] ? `${n}. ${label}` : label;
        })
        .join(", ") ||
      a.text ||
      "no answer"
    );
  };
  return [
    `# ${quiz.title || "Confirmation test"}`,
    `${log.chapter ? log.chapter + "\n" : ""}Result: ${said(last?.passed)}, ${tries.length} ${tries.length === 1 ? "try" : "tries"}, ${day(log.updatedAt)}`,
    quiz.statement,
    ...quiz.questions.flatMap((q, i) => [
      `## Question ${i + 1}`,
      ...(q.text.trim() ? [q.text] : []),
      ...(q.options.length
        ? [q.options.map((o, n) => `${n + 1}. ${choiceLabel(o)}`).join("\n")]
        : []),
      tries
        .map(
          (t, n) =>
            `- ${tries.length > 1 ? `Answer ${n + 1}` : "Answer"} (${said(t.passed)}): ${answerTo(q, t)}`,
        )
        .join("\n"),
    ]),
    ...(last
      ? [
          "## Explanation from the AI",
          ...(last.answer.basis ? [BASIS[last.answer.basis]] : []),
          last.answer.explanation,
        ]
      : []),
  ].join("\n\n");
}

/** The files of one course, by folder and name a person can follow. */
export function courseFiles(c: CourseData, folder: string): CourseExport {
  const out: CourseExport = { texts: [], media: [], held: [] };
  const write = (name: string, text: string) =>
    out.texts.push({ name: `${folder}/${name}`, text: text.trimEnd() + "\n" });
  const index = [`# ${c.title}`];
  const top = names();
  const pages = new Map(c.notes.map((n) => [n.id, n]));
  const textOf = (i: ArchiveItem) => pages.get(i.noteId ?? "")?.body ?? i.text;
  const left = new Set(c.quizzes);

  for (const archive of c.archives) {
    const source = safeSourceUrl(archive.sourceUrl);
    if (source) index.push(source);
    const chapters = [...archive.chapters].sort((a, b) => a.order - b.order);
    for (const [n, chapter] of chapters.entries()) {
      const items = archive.items
        .filter((i) => i.chapterId === chapter.id)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      // A restored backup can hold the same course twice; its tests are one.
      const tests = [...left].filter((q) =>
        q.id.startsWith(`/courses/${archive.courseId}/chapters/${chapter.id}/`),
      );
      if (!items.length && !tests.length) continue;
      const dir = top(`${two(n + 1)} ${safeName(chapter.title)}`);
      const inside = names();
      const lines: string[] = [];
      for (const [k, item] of items.entries()) {
        const name = inside(`${two(k + 1)} ${safeName(item.title)}`);
        const text = textOf(item);
        const link = safeSourceUrl(item.sourceUrl);
        // A report has its chapter's overview before its page is collected.
        const gap =
          item.status === "done"
            ? ""
            : `only part saved. ${item.error || "The rest has not been collected yet."}`;
        if (text.trim())
          write(
            `${dir}/${name}.md`,
            [
              `# ${item.title}`,
              [KIND[item.kind], link].filter(Boolean).join(" · "),
              ...(gap ? [`> Incomplete: ${gap}`] : []),
              ...(item.warning ? [`> ${item.warning}`] : []),
              text,
            ].join("\n\n"),
          );
        lines.push(
          text.trim()
            ? `- ${name} (${KIND[item.kind]})${gap && ": " + gap}`
            : `- ${name} (${KIND[item.kind]}): not saved. ${item.error || "Not collected yet."}`,
        );
        const at = `${folder}/${dir}/${name}`;
        for (const ref of item.files) {
          const [place, file, ...rest] = ref.split("/");
          if (!place || !file || rest.length) continue;
          const audio = item.kind === "audio";
          const part = /-v(\d+)$/.exec(place)?.[1];
          const label = at + (part && part !== "0" ? ` ${+part + 1}` : "");
          out.held.push({
            folder: place,
            file,
            kind: audio ? "audio" : "original",
            name: label,
          });
          if (audio)
            out.held.push({
              folder: place,
              file: "video.input",
              kind: "video",
              name: label,
            });
        }
      }
      for (const log of tests) {
        left.delete(log);
        const name = inside(
          `Test ${safeName(log.quiz.title || "Confirmation test", 110)}`,
        );
        write(`${dir}/${name}.md`, quizMarkdown(log));
        lines.push(`- ${name} (confirmation test)`);
      }
      index.push(`## ${dir}`, lines.join("\n"));
    }
  }
  if (left.size) {
    const dir = top("Confirmation tests");
    const inside = names();
    for (const log of left)
      write(
        `${dir}/${inside(safeName(log.quiz.title || "Confirmation test"))}.md`,
        quizMarkdown(log),
      );
    index.push(`## ${dir}`, `${left.size} without a collected chapter`);
  }
  const taken = new Set(
    c.archives.flatMap((a) => a.items.map((i) => i.noteId ?? "")),
  );
  const own = c.notes.filter((n) => !taken.has(n.id));
  if (own.length) {
    const dir = top("Library pages");
    const inside = names();
    const lines: string[] = [];
    for (const n of own) {
      const name = inside(safeName(n.title));
      write(
        `${dir}/${name}.md`,
        [`# ${n.title}`, ...(n.sourceUrl ? [n.sourceUrl] : []), n.body].join(
          "\n\n",
        ),
      );
      lines.push(`- ${name}`);
      const recording = c.media.find((m) => m.id === n.mediaId);
      if (recording) {
        const ext = /\.[a-z0-9]{1,5}$/i.exec(recording.name)?.[0] ?? "";
        out.media.push({
          name: `${folder}/${dir}/${name}${ext}`,
          blob: recording.blob,
        });
      }
    }
    index.push(`## ${dir}`, lines.join("\n"));
  }
  if (c.cards.length)
    write(
      `${top("Review cards")}.md`,
      `# Review cards\n\n` +
        c.cards
          .map(
            (card) =>
              `**Q:** ${card.front}\n\n**A:** ${card.back}${card.citation ? `\n\n> ${card.citation.quote}\n> (${card.citation.title})` : ""}`,
          )
          .join("\n\n---\n\n"),
    );
  if (c.tasks.length)
    write(
      `${top("Deadlines")}.md`,
      `# Deadlines\n\n` +
        [...c.tasks]
          .sort((a, b) => a.due.localeCompare(b.due))
          .map(
            (t) =>
              `- [${t.done ? "x" : " "}] ${t.due ? t.due + " " : ""}${t.title}`,
          )
          .join("\n"),
    );
  write(`${top("Contents")}.md`, index.join("\n\n"));
  write(
    `${top("data")}.json`,
    JSON.stringify(
      {
        format: "zenrich-course",
        version: 1,
        title: c.title,
        collections: c.archives.map((a) => ({
          courseId: a.courseId,
          sourceUrl: safeSourceUrl(a.sourceUrl),
          chapters: a.chapters,
          items: a.items.map((i) => ({
            title: i.title,
            chapterId: i.chapterId,
            kind: i.kind,
            order: i.order,
            status: i.status,
            sourceUrl: safeSourceUrl(i.sourceUrl),
            warning: i.warning,
            text: textOf(i),
          })),
        })),
        confirmationTests: c.quizzes,
        libraryPages: own.map(({ id, mediaId, ...n }) => n),
        reviewCards: c.cards.map(({ front, back, citation }) => ({
          front,
          back,
          quote: citation?.quote,
          source: citation?.title,
        })),
        deadlines: c.tasks.map(({ title, due, done }) => ({
          title,
          due,
          done,
        })),
      },
      null,
      2,
    ),
  );
  return out;
}

const README = `Zenrich course export

Each folder is one course. Contents.md lists what is in it.
Chapters are numbered in the order Study shows them. In each chapter:
  NN title.md      the transcript of a lecture, or the text of a material
  NN title.pdf ... the original file, if you chose to include it
  Test title.md    a confirmation test with the answers sent and the result
data.json holds the same texts for other programs.

Transcripts and text from pictures are machine-made. Check names, numbers
and quotations against the original. These files are not encrypted.
`;

/** Lay out the chosen courses; each gets its own folder. */
export function layOut(courses: CourseData[]): CourseExport {
  const folder = names();
  const parts = courses.map((c) => courseFiles(c, folder(safeName(c.title))));
  return {
    texts: [
      { name: "README.txt", text: README },
      ...parts.flatMap((p) => p.texts),
    ],
    media: parts.flatMap((p) => p.media),
    held: parts.flatMap((p) => p.held),
  };
}

export async function zipCourses(plan: CourseExport, recordings: boolean) {
  const entries: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  // Notepad and Excel on Windows need the mark to read Japanese as UTF-8.
  for (const t of plan.texts)
    entries[t.name] = strToU8(
      (t.name.endsWith(".json") ? "" : "\ufeff") +
        (t.name.endsWith(".txt") ? t.text.replace(/\n/g, "\r\n") : t.text),
    );
  if (recordings)
    for (const m of plan.media)
      entries[m.name] = [
        new Uint8Array(await m.blob.arrayBuffer()),
        { level: 0 },
      ];
  return zipSync(entries, { level: 6 });
}
