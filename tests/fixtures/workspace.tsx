// Development-only synthetic data. This entry is never part of the production build.
import "./desktop-stub";
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../src/ui/App";
import { db, newNote } from "../../src/core/db";
import { defaultSettings } from "../../src/core/schema";
import { localProvider } from "../../src/ai/local-provider";
import { newRun } from "../../src/study/model";
import "../../src/ui/styles.css";
import { seedCards } from "./cards-seed";
import { LECTURES } from "./search-seed";
if (location.hostname !== "127.0.0.1" || location.port !== "4174")
  throw new Error("Use the isolated QA server on port 4174.");
if (!(await db.settings.get("main"))) {
  const plan = {
    course: "/courses/100",
    courseTitle:
      "Environmental Anthropology — Fieldwork, Communities and the Changing World",
    chapters: Array.from({ length: 15 }, (_, i) => ({
      path: `/courses/100/chapters/${i + 1}`,
      title: `${i + 1}. ${i === 4 ? "Listening, observation and the ethics of fieldwork" : "Course chapter"}`,
    })),
    originChapter: "/courses/100/chapters/4",
    start: 0,
    scope: "course" as const,
    quizzes: true,
  };
  const real = newRun(plan);
  real.checkpoint.chapter = plan.chapters[4].path;
  real.checkpoint.labels = ["How to record a field interview"];
  real.checkpoint.completed = 7;
  real.checkpoint.attempts = 5;
  real.checkpoint.message =
    "Paused. Your position is saved; resume explicitly on Study.";
  real.checkpoint.reports = [
    {
      chapter: plan.originChapter,
      title: "Fieldwork methods: reflection report",
    },
  ];
  const diagnostic = newRun(plan);
  diagnostic.checkpoint.chapter = plan.chapters[0].path;
  diagnostic.updatedAt += 1000;
  diagnostic.checkpoint.message =
    "Synthetic diagnostic run, not the selected position.";
  await db.studyRuns.bulkAdd([real, diagnostic]);
  await db.settings.put({
    ...defaultSettings,
    modules: ["study", ...defaultSettings.modules],
    studyRunId: real.id,
    // `&ai=missing|ready` starts on local AI (see desktop-stub.ts).
    provider: new URLSearchParams(location.search).has("ai")
      ? { ...localProvider }
      : {
          ...defaultSettings.provider,
          baseUrl: "https://openrouter.ai/api/v1",
          model: "nvidia/nemotron-3-ultra-550b-a55b:free",
          freeOnly: true,
        },
  });
  await db.notes.bulkAdd(
    Array.from({ length: 45 }, (_, i) =>
      newNote({
        title:
          i === 0
            ? "Week 5 · Interview notes and questions for the next seminar"
            : `Reading ${i} · Observations from the field`,
        body: "Synthetic local QA material. No university content.",
        course: i % 2 ? "Learning science" : "Environmental anthropology",
        updatedAt: Date.now() - i * 1000,
      }),
    ),
  );
  await db.tasks.bulkAdd(
    [
      "Submit fieldwork reflection",
      "Read the next seminar paper",
      "Prepare questions for the tutor",
    ].map((title, i) => ({
      id: crypto.randomUUID(),
      title,
      course: "Environmental anthropology",
      due: new Date(Date.now() + i * 86400000).toISOString().slice(0, 10),
      done: false,
      createdAt: Date.now(),
    })),
  );
  if (new URLSearchParams(location.search).has("cards")) await seedCards();
  // `&lectures`: a few pages with real sentences, for the search.
  if (new URLSearchParams(location.search).has("lectures"))
    await db.notes.bulkAdd(LECTURES.map((n) => newNote(n)));
}
if (!(await db.courseArchives.count())) {
  // Synthetic collected course: two chapters, audio, a document and a report.
  const chapters = [
    { id: "1", title: "1. Why fieldwork matters", order: 1 },
    { id: "2", title: "2. Listening and observation", order: 2 },
  ];
  const item = (
    chapter: number,
    n: number,
    kind: "audio" | "document" | "report",
    title: string,
    status: "done" | "pending" | "missing" | "error",
    text = "",
  ) => ({
    id: `100-${chapter}-${kind}-${n}`,
    courseId: "100",
    chapterId: String(chapter),
    materialId: String(n),
    chapterTitle: chapters[chapter - 1].title,
    title,
    order: chapter * 10 + n,
    kind,
    sourceUrl: "",
    selected: status !== "missing",
    status,
    text,
    files: [],
    ...(status === "error"
      ? { error: "The download was refused. Retry later." }
      : {}),
  });
  await db.courseArchives.add({
    id: "100",
    courseId: "100",
    title:
      "Environmental Anthropology — Fieldwork, Communities and the Changing World",
    sourceUrl: "https://www.nnn.ed.nico/courses/100",
    chapters,
    items: [
      item(
        1,
        1,
        "audio",
        "Lecture: what is fieldwork?",
        "done",
        "Synthetic transcript text for QA.",
      ),
      item(
        1,
        2,
        "document",
        "Slides: fieldwork history",
        "done",
        "Synthetic extracted slides.",
      ),
      item(
        1,
        3,
        "report",
        "Report instructions: fieldwork reflection",
        "done",
        "Write 1,200 characters about your own observation. (Synthetic.)",
      ),
      item(2, 1, "audio", "Lecture: how to listen", "pending"),
      item(2, 2, "document", "Reading: ethics of observation", "error"),
      item(2, 3, "document", "Appendix (not available)", "missing"),
    ],
    createdAt: Date.now() - 86400000,
    updatedAt: Date.now() - 3600000,
    keepVideo: false,
  });
}
// `?chat=mock` points the Assistant at tests/fixtures/assistant-mock.mjs
// (run it first) and adds numbered lecture pages for line citations.
if (new URLSearchParams(location.search).get("chat") === "mock") {
  const settings = (await db.settings.get("main"))!;
  await db.settings.put({
    ...settings,
    modules: [...new Set([...settings.modules, "assistant"])],
    provider: {
      ...defaultSettings.provider,
      protocol: "openai",
      baseUrl: "http://127.0.0.1:4175/v1",
      model: "mock-agent",
      freeOnly: false,
    },
  });
  const lecture = [
    "Lecture 5 · Listening, observation and the ethics of fieldwork",
    "",
    "Today we look at what it means to observe people who have agreed to be studied.",
    "Fieldwork is a relationship, and every relationship changes over time.",
    "Informed consent is not a form you sign once at the start.",
    "Explain the purpose of the study before you record anything.",
    "Ask again when the topic becomes more personal than first agreed.",
    "People may withdraw at any time, and you should tell them so plainly.",
    "Write down how and when consent was given in your field notes.",
    "",
    ...Array.from(
      { length: 110 },
      (_, i) => `Synthetic lecture line ${i + 11}: observation notes continue.`,
    ),
  ].join("\n");
  const long =
    "Transcript (single line, synthetic): " +
    "the interviewer listens and the speaker continues. ".repeat(400) +
    "Reciprocity means giving something back to the community, such as sharing results in their language. " +
    "the discussion moves on to field diaries. ".repeat(400);
  const pages = [
    {
      id: "qa-lecture-5",
      title:
        "5. Listening, observation and the ethics of fieldwork · Transcript",
      body: lecture,
    },
    {
      id: "qa-transcript-long",
      title: "Seminar recording · Transcript",
      body: long,
    },
    {
      id: "qa-handout",
      title: "Handout · Consent checklist",
      body: "Consent checklist\n1. Purpose explained\n2. Recording agreed\n3. Withdrawal explained",
    },
  ];
  for (const page of pages)
    if (!(await db.notes.get(page.id)))
      await db.notes.add(
        newNote({ ...page, course: "Environmental anthropology" }),
      );
  const archive = await db.courseArchives.get("100");
  if (archive && !archive.chapters.some((c) => c.id === "5"))
    await db.courseArchives.put({
      ...archive,
      chapters: [
        ...archive.chapters,
        {
          id: "5",
          title: "5. Listening, observation and the ethics of fieldwork",
          order: 5,
        },
      ],
      items: [
        ...archive.items,
        {
          ...archive.items[0],
          id: "100-5-audio-1",
          chapterId: "5",
          chapterTitle: "5. Listening, observation and the ethics of fieldwork",
          title: "Lecture: listening and consent",
          order: 51,
          status: "done",
          noteId: "qa-lecture-5",
        },
      ],
    });
}
const scenario = new URLSearchParams(location.search).get("state");
const selected = (await db.settings.get("main"))?.studyRunId;
if (selected && scenario) {
  const r = await db.studyRuns.get(selected);
  if (r) {
    if (scenario === "waiting") {
      r.status = "waiting";
      r.checkpoint.message =
        "The free provider has reached its daily limit. No paid connection will be used.";
      r.checkpoint.resumeAt = Date.now() + 3600000;
    }
    if (scenario === "authentication") {
      r.status = "paused";
      r.checkpoint.message =
        "Official face authentication is required. Complete it on Study to continue.";
      r.checkpoint.resumeAt = 0;
    }
    if (scenario === "failed") {
      r.checkpoint.notices = [1, 2].map((n) => ({
        title: "【確認テスト】",
        basis: "guess" as const,
        detail:
          "Fallback pick — AI could not answer (Lecture context is incomplete: Lecture materials · Image 4 of 6: Unsupported document format. Choose a PDF, DOCX or PPTX file.). Picked choice 3. Study did not open the quiz again.",
        url: `${r.checkpoint.chapter}/exercise/${n}`,
        failed: true,
      }));
    }
    if (scenario === "stopped") {
      r.status = "stopped";
      r.checkpoint.message = "Stopped. Resume explicitly when ready.";
      r.checkpoint.resumeAt = 0;
    }
    if (scenario === "done") {
      r.status = "done";
      r.checkpoint.message =
        "Videos and quizzes processed. Reports remain unsubmitted.";
      r.checkpoint.resumeAt = 0;
    }
    if (scenario === "paused") {
      r.status = "paused";
      r.checkpoint.message =
        "Paused. Your position is saved; resume explicitly on Study.";
      r.checkpoint.resumeAt = 0;
    }
    if (["preparing", "sources", "context-error"].includes(scenario)) {
      r.status = scenario === "context-error" ? "paused" : "running";
      r.checkpoint.phase = "solving";
      r.checkpoint.resumeAt = 0;
      r.checkpoint.context = {
        status:
          scenario === "context-error"
            ? "error"
            : scenario === "preparing"
              ? "preparing"
              : "ready",
        sources:
          scenario === "preparing"
            ? []
            : [
                {
                  id: "100-5-lecture-1",
                  title:
                    "Lecture: listening, observation and the ethics of fieldwork",
                  url: "https://www.nnn.ed.nico/courses/100/chapters/5",
                },
                {
                  id: "100-5-lecture-1-ref0",
                  title:
                    "Complete fieldwork reading — slides, image regions and final appendix",
                  url: "",
                },
              ],
        fingerprint: "synthetic-qa",
        prompt:
          scenario === "sources"
            ? "Synthetic question and complete sources.\n" +
              "Full lecture and document text. ".repeat(1000) +
              "\nFINAL MATERIAL REGION"
            : "",
        ...(scenario === "context-error"
          ? {
              error:
                "The complete lecture materials exceed the source budget. Increase it for every Study connection, then resume. No text was omitted or sent.",
            }
          : {}),
      };
      r.checkpoint.message =
        scenario === "preparing"
          ? "Preparing the preceding lecture and its attached materials…"
          : scenario === "sources"
            ? "Lecture and materials ready. Preparing an answer…"
            : r.checkpoint.context.error!;
    }
    await db.studyRuns.put(r);
  }
}
createRoot(document.getElementById("root")!).render(<App />);
