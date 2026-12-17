// `&cards` in the QA address: decks, cards in every state, and two pages with
// text to make cards from. Synthetic content written for QA.
import { db, newNote } from "../../src/core/db";
export { SUGGESTED } from "./cards-suggested";

export const FIELDWORK = `Participant observation means taking part in everyday life while recording what happens. Field notes should separate what was observed from the researcher's interpretation. Informed consent is an ongoing conversation, not a single signature. Anonymity protects people who could be identified from small details such as a job title or a street name.`;
export const MEMORY = `Retrieval practice strengthens memory more than rereading. Spacing reviews over days works better than massing them in one session. A desirable difficulty slows learning in the moment but improves long-term retention.`;

export async function seedCards() {
  const now = Date.now();
  const min = 60_000,
    day = 86_400_000;
  const field = newNote({
    title: "Week 6 · Fieldwork ethics and participant observation",
    body: FIELDWORK,
    course: "Environmental anthropology",
    kind: "transcript",
    updatedAt: now + 2000,
  });
  const memory = newNote({
    title: "Reading · Why spaced retrieval works",
    body: MEMORY,
    course: "Learning science",
    updatedAt: now + 1000,
  });
  await db.notes.bulkAdd([field, memory]);
  // The recording the transcript came from, so Lectures shows it finished.
  const audio = newNote({
    title: "Week 6 lecture recording.m4a",
    kind: "lecture",
    mediaId: crypto.randomUUID(),
    course: field.course,
    updatedAt: now,
  });
  try {
    await db.media.add({
      id: audio.mediaId!,
      name: audio.title,
      type: "audio/mp4",
      blob: new Blob([new Uint8Array(16)], { type: "audio/mp4" }),
    });
  } catch {
    // Playwright's WebKit cannot keep a Blob in IndexedDB; the recording is
    // only for the audio player, and the transcript still shows without it.
  }
  await db.notes.add(audio);
  await db.transcriptionJobs.add({
    audioId: audio.id,
    mediaId: audio.mediaId!,
    transcriptId: field.id,
    baseUrl: "http://127.0.0.1:8178/v1",
    model: "whisper-large-v3",
    nextSeconds: 5400,
    duration: 5400,
    complete: true,
  });
  const anth = {
    id: crypto.randomUUID(),
    name: "Environmental anthropology",
    createdAt: now,
  };
  const learn = {
    id: crypto.randomUUID(),
    name: "Learning science",
    createdAt: now,
  };
  const methods = {
    id: crypto.randomUUID(),
    name: "Research methods",
    createdAt: now,
  };
  await db.decks.bulkAdd([anth, learn, methods]);
  const card = (
    deckId: string | undefined,
    front: string,
    back: string,
    due: number,
    reviews: number,
    interval: number,
    extra: object = {},
  ) => ({
    id: crypto.randomUUID(),
    deckId,
    front,
    back,
    course: "",
    due,
    reviews,
    interval,
    ...extra,
  });
  await db.cards.bulkAdd([
    card(
      anth.id,
      "What is the difference between an emic and an etic account?",
      "An emic account describes a culture in its members' own terms; an etic account uses the observer's categories so cultures can be compared.",
      now - 2 * day,
      4,
      6,
      {
        course: "Environmental anthropology",
        citation: {
          noteId: field.id,
          title: field.title,
          quote:
            "Field notes should separate what was observed from the researcher's interpretation.",
        },
      },
    ),
    card(
      anth.id,
      "Why do ethnographers stay in the field for a long time?",
      "Trust and ordinary routines take months to see; short visits mostly record how people present themselves to strangers.",
      now - 3 * 60 * min,
      2,
      2,
      { course: "Environmental anthropology" },
    ),
    card(
      anth.id,
      "What is a key informant?",
      "A community member who helps the researcher understand local practices and introduces them to others.",
      now - 10 * min,
      1,
      1,
    ),
    card(
      anth.id,
      "Name one risk of photographing participants.",
      "Photos can identify people even when names are removed.",
      now,
      0,
      0,
    ),
    card(
      anth.id,
      "What does reflexivity ask of a researcher?",
      "To examine how their own position and assumptions shape what they observe and record.",
      now,
      0,
      0,
    ),
    ...Array.from({ length: 9 }, (_, i) =>
      card(
        anth.id,
        `Fieldwork term ${i + 1}: what does it mean?`,
        "A synthetic QA card.",
        now + (i + 1) * day,
        3,
        i + 2,
      ),
    ),
    ...[
      "Spacing effect",
      "Testing effect",
      "Interleaving",
      "Elaboration",
      "Dual coding",
      "Concrete examples",
    ].map((t, i) =>
      card(
        learn.id,
        `What is the ${t.toLowerCase()}?`,
        "A synthetic QA card.",
        now + (2 + i * 3) * day,
        4,
        3 + i,
      ),
    ),
    card(
      undefined,
      "When is the seminar paper due?",
      "Friday of week 8, before the tutorial.",
      now - day,
      1,
      1,
    ),
    card(
      undefined,
      "Office hours room",
      "Online; the link is on the course page.",
      now + 5 * day,
      2,
      4,
    ),
  ]);
}
