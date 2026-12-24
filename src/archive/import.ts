import { db, newNote } from "../core/db";
import { courseArchiveSchema, safeSourceUrl } from "./model";
import { withWorkspaceImport } from "../core/workspace-import";

/** Imported source text remains readable in Library even without a report. */
export async function importCollection(value: unknown) {
  return withWorkspaceImport(async () => {
    if (value instanceof File) {
      if (value.size > 200 * 1024 * 1024)
        throw new Error("Import a collection smaller than 200 MB.");
      value = JSON.parse(await value.text());
    }
    return saveCollection(value);
  });
}
async function saveCollection(value: unknown) {
  const archive = courseArchiveSchema.parse(value);
  archive.id = crypto.randomUUID();
  archive.updatedAt = Date.now();
  archive.sourceUrl = safeSourceUrl(archive.sourceUrl);
  archive.items = archive.items.map((item) => ({
    ...item,
    sourceUrl: safeSourceUrl(item.sourceUrl),
    files: [],
    noteId: item.text.trim() ? `archive-${archive.id}-${item.id}` : undefined,
  }));
  await db.transaction("rw", [db.courseArchives, db.notes], async () => {
    for (const item of archive.items)
      if (item.noteId)
        await db.notes.add(
          newNote({
            id: item.noteId,
            title: item.title.slice(0, 300),
            body: item.text,
            course: archive.title.slice(0, 200),
            sourceUrl: item.sourceUrl,
            kind: item.kind === "audio" ? "transcript" : "document",
          }),
        );
    // An uncollected report already holds its outline. Its note stays readable,
    // but collecting the source later must save the full text in its own note.
    for (const item of archive.items)
      if (item.status !== "done") item.noteId = undefined;
    await db.courseArchives.add(archive);
  });
  return archive;
}
