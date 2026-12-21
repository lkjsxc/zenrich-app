import { db } from "../core/db";
import { refreshArchive, type CourseArchive } from "./model";
import { discoverCourse } from "./source";
import { withWorkspaceImport } from "../core/workspace-import";
import { retitleMaterials, syncNoteTitles } from "./titles";

/** Discovery is a pending workspace import, even before any records exist. */
export async function discoverAndSaveCourse(
  courseId: string,
  signal: AbortSignal,
  progress: (message: string) => void,
  preferredId?: string,
) {
  return withWorkspaceImport(async () => {
    const discovered = await discoverCourse(courseId, signal, progress);
    return saveDiscoveredCourse(discovered, preferredId);
  });
}

/** Refresh the same course atomically; never replace a live collection. */
export async function saveDiscoveredCourse(
  discovered: CourseArchive,
  preferredId?: string,
) {
  return db.transaction(
    "rw",
    [db.courseArchives, db.archiveJobs, db.notes],
    async () => {
      const jobs = await db.archiveJobs
        .where("courseId")
        .equals(discovered.courseId)
        .toArray();
      if (
        jobs.some(
          (job) =>
            job.status === "running" && job.updatedAt > Date.now() - 30_000,
        )
      )
        throw new Error(
          "Stop the active collection before refreshing its sources.",
        );
      const saved = await db.courseArchives
        .where("courseId")
        .equals(discovered.courseId)
        .sortBy("updatedAt");
      const previous =
        saved.find((item) => item.id === preferredId) ?? saved.at(-1);
      const archive = refreshArchive(discovered, previous);
      // Re-discovery renames materials collected under older title rules.
      const renamed = retitleMaterials(archive);
      await db.courseArchives.put(archive);
      await syncNoteTitles(renamed);
      const job = jobs.find((item) => item.id === archive.id);
      if (
        job?.status === "done" &&
        archive.items.some((item) => item.selected && item.status !== "done")
      )
        await db.archiveJobs.update(job.id, {
          status: "paused",
          stage: "Review sources",
          itemId: "",
          updatedAt: Date.now(),
          message:
            "New sources found. Review the selection, then choose Resume.",
        });
      return archive;
    },
  );
}
