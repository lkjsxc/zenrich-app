import { db } from "./db";
import { noteSchema, type Note } from "./schema";

// Update editable fields only: a concurrent pin, capture, or deletion wins.
export async function saveNoteFields(draft: Note) {
  const value = noteSchema.parse({
    ...draft,
    title: draft.title.trim() || "Untitled note",
  });
  await db.notes.update(value.id, {
    title: value.title,
    body: value.body,
    course: value.course,
    sourceUrl: value.sourceUrl,
    updatedAt: Date.now(),
  });
}
