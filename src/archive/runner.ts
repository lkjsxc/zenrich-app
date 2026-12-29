import {
  isPrivateCollector,
  privateText,
  privateSource,
  privateHtml,
} from "./desktop-runtime";
import { db, newNote } from "../core/db";
import {
  DOCUMENT_EXTRACTION_VERSION,
  documentFilename,
  identifyDocument,
  decodeDocumentText,
} from "../core/document-formats";
import { documentSourceIdentity, refreshDocumentExtraction } from "./documents";
import { extractDocument } from "../core/documents";
import {
  CollectionPause,
  readStudy,
  readMaterial,
  movieSources,
  desktopSectionSource,
  extractHtml,
} from "./source";
import { parseHls } from "./hls";
import { LocalArchive } from "./native";
import {
  documentHeading,
  fileFormat,
  retitleMaterials,
  syncNoteTitles,
  type TitleChange,
} from "./titles";
import { type CourseArchive, type ArchiveItem, type ArchiveJob } from "./model";

const controllers = new Map<string, AbortController>();
const delay = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const end = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", end);
      resolve();
    }, ms);
    signal.addEventListener("abort", end, { once: true });
  });
export function stopCollection(id: string) {
  controllers.get(id)?.abort();
}
export const collectionActive = (id: string) => controllers.has(id);
export async function localText(
  local: LocalArchive,
  job: string,
  file: string,
) {
  let text = "",
    offset = 0;
  for (;;) {
    const part = await local.call("read-text", { job, file, offset });
    text += part.text;
    if (part.done) return text;
    if (part.next <= offset)
      throw new Error("Local text checkpoint did not advance.");
    offset = part.next;
  }
}
export async function waitLocal(
  local: LocalArchive,
  job: string,
  signal: AbortSignal,
  progress: (s: string) => Promise<void>,
) {
  const cancel = () => {
    void local.call("cancel", { job }).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const s = await local.call("status", { job });
      if (s.state === "done") return s.result;
      if (["error", "paused", "idle"].includes(s.state))
        throw new Error(s.error || "Local processing stopped. Choose Resume.");
      await progress(s.stage || "Processing locally…");
      await delay(1000, signal);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
function linksToAncestor(assets: string[], ancestors: string[]) {
  if (!assets.length) return false;
  const normalized = (value: string) => {
    const u = new URL(value);
    u.hash = "";
    return u.href;
  };
  // The viewer is always first. Later invalid ancestors must stay unread on a hit.
  const normalizedAncestors = [normalized(ancestors[0])];
  for (const url of assets) {
    const asset = normalized(url);
    for (let i = 0; i < ancestors.length; i++) {
      normalizedAncestors[i] ??= normalized(ancestors[i]);
      if (normalizedAncestors[i] === asset) return true;
    }
  }
  return false;
}

export type CollectionOptions = {
  itemIds?: string[];
  ownerRunId?: string;
  signal?: AbortSignal;
  progress?: (message: string) => Promise<void>;
  // Context resolution already holds the same cross-window collection lock.
  locked?: boolean;
  /** The item a Study run is playing now: not watched to its end yet. */
  playing?: string;
};
export async function runCollection(
  id: string,
  options: CollectionOptions = {},
) {
  if (controllers.has(id))
    throw new Error("This collection is already running.");
  options.signal?.throwIfAborted();
  const selected = (item: ArchiveItem) =>
    options.itemIds
      ? options.itemIds.some(
          (root) => item.id === root || item.id.startsWith(root + "-a"),
        )
      : item.selected;
  const control = new AbortController();
  controllers.set(id, control);
  const cancel = () => control.abort();
  options.signal?.addEventListener("abort", cancel, { once: true });
  const signal = control.signal;
  const local = new LocalArchive();
  const disconnect = () => local.close();
  signal.addEventListener("abort", disconnect, { once: true });
  try {
    const collect = async (lock: unknown) => {
      if (!lock)
        throw new Error(
          "Another collection is running in a different workspace.",
        );
      const archive = await db.courseArchives.get(id);
      if (!archive) throw new Error("Collection not found.");
      refreshDocumentExtraction(archive, selected);
      const renamed: TitleChange[] = retitleMaterials(archive);
      await db.courseArchives.put(archive);
      await syncNoteTitles(renamed.splice(0));
      const previous = await db.archiveJobs.get(id);
      if (previous?.resumeAt && previous.resumeAt > Date.now())
        throw new Error(
          `Wait until the retry time ${new Date(previous.resumeAt).toLocaleString()} before resuming.`,
        );
      const job: ArchiveJob = {
        id,
        archiveId: id,
        ownerRunId: options.ownerRunId,
        courseId: archive.courseId,
        status: "running",
        itemId: "",
        stage: "prepare",
        message: "Preparing local processing…",
        updatedAt: Date.now(),
      };
      await db.transaction("rw", [db.studyRuns, db.archiveJobs], async () => {
        const studying = await db.studyRuns
          .where("plan.course")
          .equals(`/courses/${archive.courseId}`)
          .toArray();
        if (
          options.ownerRunId &&
          !studying.some(
            (r) =>
              r.id === options.ownerRunId &&
              ["running", "waiting"].includes(r.status),
          )
        )
          throw new Error("The owning Study run is no longer active.");
        if (
          studying.some(
            (r) =>
              r.id !== options.ownerRunId &&
              ["running", "waiting"].includes(r.status),
          )
        )
          throw new Error(
            "Stop Study autopilot for this course before collecting.",
          );
        await db.archiveJobs.put(job);
      });
      const lease = setInterval(() => {
        void db.archiveJobs.update(id, { updatedAt: Date.now() });
      }, 10000);
      const progress = async (message: string) => {
        job.message = privateText(message);
        job.updatedAt = Date.now();
        await db.archiveJobs.put({ ...job });
        if (!signal.aborted) await options.progress?.(job.message);
      };
      const save = async () => {
        renamed.push(...retitleMaterials(archive));
        archive.updatedAt = Date.now();
        await db.courseArchives.put(structuredClone(archive));
        await syncNoteTitles(renamed.splice(0));
      };
      await progress(job.message);
      const sourceCache = new Map<string, Promise<string>>();
      const htmlCache = new Map<
        string,
        Promise<ReturnType<typeof extractHtml>>
      >();
      const movies = new Map<string, ReturnType<typeof movieSources>>();
      const getMovie = (item: ArchiveItem) => {
        if (!movies.has(item.id))
          movies.set(
            item.id,
            movieSources(item, signal, item.id === options.playing),
          );
        return movies.get(item.id)!;
      };
      const urlFor = (item: ArchiveItem): Promise<string> => {
        const cached = sourceCache.get(item.id);
        if (cached) return cached;
        const result = (async () => {
          const asset = item.id.match(/^(.*)-a(\d+)$/);
          const reference = item.id.match(/^(.*)-ref(\d+)$/);
          if (asset) {
            const parent = archive.items.find((i) => i.id === asset[1]);
            if (!parent)
              throw new Error(
                "The source document is missing from this collection.",
              );
            const url = await urlFor(parent);
            if (!htmlCache.has(parent.id))
              htmlCache.set(
                parent.id,
                (async () =>
                  extractHtml(
                    await (await readStudy(url, signal)).text(),
                    url,
                  ))(),
              );
            const found = (await htmlCache.get(parent.id)!).assets[
              Number(asset[2])
            ];
            if (!found)
              throw new Error("This attachment is no longer listed by Study.");
            return found;
          }
          if (reference) {
            const parent = archive.items.find((i) => i.id === reference[1]);
            if (!parent)
              throw new Error(
                "The source lecture is missing from this collection.",
              );
            const found = (await getMovie(parent)).references[
              Number(reference[2])
            ];
            if (!found)
              throw new Error("This material is no longer listed by Study.");
            return found;
          }
          const u = new URL(
            isPrivateCollector() && item.kind !== "audio"
              ? await desktopSectionSource(item, signal)
              : item.sourceUrl,
          );
          if (u.pathname.startsWith("/contents/"))
            u.searchParams.set("content_type", "zen_univ");
          return u.href;
        })();
        sourceCache.set(item.id, result);
        return result;
      };
      try {
        await local.connect();
        if (
          archive.items.some(
            (i) => selected(i) && i.kind === "audio" && i.status !== "done",
          )
        ) {
          await local.call("prepare", {});
          await waitLocal(local, "prepare", signal, progress);
        }
        for (let n = 0; n < archive.items.length; n++) {
          const item = archive.items[n];
          // Handouts are found by position. Before reading one that a finished
          // lecture still waits for, compare them with Study's list of today.
          const relist =
            item.kind === "audio" &&
            item.status === "done" &&
            archive.items.some(
              (i) =>
                i.id.startsWith(`${item.id}-ref`) &&
                i.status !== "done" &&
                selected(i),
            );
          if (!relist && (!selected(item) || item.status === "done")) continue;
          signal.throwIfAborted();
          job.itemId = item.id;
          const folder = `${archive.id}-${item.id}`;
          try {
            if (!relist) {
              item.error = undefined;
              item.status = "downloading";
            }
            await save();
            await progress(`${item.chapterTitle} · ${item.title}`);
            if (item.kind === "audio") {
              const sources = await getMovie(item);
              for (const [r, url] of sources.references.entries()) {
                const heading = privateText(sources.referenceTitles[r] ?? "");
                const childId = `${item.id}-ref${r}`;
                const sourceIdentity = await documentSourceIdentity(url);
                sourceCache.set(childId, Promise.resolve(url));
                // Study may add or replace a handout before a resume. As in
                // prepareQuizContext, never keep another document's text here.
                const old = archive.items.find((i) => i.id === childId);
                if (old && old.sourceIdentity !== sourceIdentity)
                  archive.items = archive.items.filter(
                    (i) => i.id !== childId && !i.id.startsWith(childId + "-a"),
                  );
                if (!archive.items.some((i) => i.id === childId))
                  archive.items.push({
                    ...item,
                    id: childId,
                    materialId: `${item.materialId}-ref${r}`,
                    kind: "document",
                    // Final titles come from retitleMaterials on save.
                    title: `${item.title} · Lecture materials`,
                    ...(heading ? { heading: heading.slice(0, 200) } : {}),
                    order: item.order + r + 1,
                    sourceUrl: privateSource(
                      url,
                      item.courseId,
                      item.chapterId,
                    ),
                    sourceIdentity,
                    status: "pending",
                    text: "",
                    files: [],
                    // The earlier document's note stays in Library.
                    noteId: old ? crypto.randomUUID() : undefined,
                    warning: undefined,
                  });
              }
              await save();
              if (relist) continue;
              if (!sources.videos.length || sources.videos.some((v) => !v.url))
                throw new Error(
                  "No accessible video file was supplied by Study.",
                );
              let full = "";
              for (const [videoIndex, video] of sources.videos.entries()) {
                const videoFolder = `${folder}-v${videoIndex}`;
                const existing: string[] = (
                  await local.call("files", { job: videoFolder })
                ).files;
                const files: string[] = [];
                if (!existing.includes("audio.wav")) {
                  if (video.hls) {
                    let url = video.url,
                      playlist;
                    let depth = 0;
                    do {
                      if (++depth > 4)
                        throw new Error("Too many nested HLS playlists.");
                      playlist = parseHls(
                        await (await readStudy(url, signal)).text(),
                        url,
                      );
                      if (playlist.variant) url = playlist.variant;
                    } while (playlist.variant);
                    for (const [partIndex, part] of playlist.files.entries()) {
                      const name = `segment-${String(partIndex).padStart(6, "0")}.bin`;
                      files.push(name);
                      await progress(
                        `${item.title} · Downloading part ${partIndex + 1}/${playlist.files.length}`,
                      );
                      if (!existing.includes(name))
                        await local.upload(
                          videoFolder,
                          name,
                          await readStudy(part.url, signal, part.range),
                          signal,
                        );
                    }
                  } else {
                    files.push("video.mp4");
                    if (!existing.includes("video.mp4"))
                      await local.upload(
                        videoFolder,
                        "video.mp4",
                        await readStudy(video.url, signal),
                        signal,
                      );
                  }
                }
                item.status = "transcribing";
                await save();
                await local.call("transcribe", {
                  job: videoFolder,
                  files,
                  keepVideo: archive.keepVideo,
                });
                const result = await waitLocal(
                  local,
                  videoFolder,
                  signal,
                  progress,
                );
                full += `${sources.videos.length > 1 ? `## Recording ${videoIndex + 1}\n\n` : ""}${await localText(local, videoFolder, result.file)}\n\n`;
                const audioRef = `${videoFolder}/${result.audio}`;
                if (!item.files.includes(audioRef)) item.files.push(audioRef);
              }
              item.text = full.trim();
              item.warning =
                "Automatic speech recognition. Review names, numbers and quotations against the recording.";
              if (!item.text)
                throw new Error(
                  "No speech was recognized. The extracted audio remains saved.",
                );
            } else {
              const resolvedUrl = await urlFor(item);
              const response = await readMaterial(resolvedUrl, signal);
              const contentType = response.headers.get("content-type") ?? "";
              const blob = await response.blob();
              if (blob.size > 50 * 1024 * 1024)
                throw new Error(
                  "This document exceeds 50 MB. Split it before importing; no text was omitted.",
                );
              const originalName = documentFilename(
                response.url || resolvedUrl,
                response.headers.get("content-disposition") ?? "",
              );
              const file = new File([blob], originalName, {
                type: contentType,
              });
              const identified = await identifyDocument(file);
              item.format = identified.extension.slice(0, 20);
              if (identified.format === "html") {
                const html = decodeDocumentText(
                  await blob.arrayBuffer(),
                  contentType,
                );
                const extracted = extractHtml(
                  html,
                  response.url || resolvedUrl,
                );
                htmlCache.set(item.id, Promise.resolve(extracted));
                if (/-ref\d+$/.test(item.id) && !item.heading) {
                  const heading = privateText(documentHeading(html));
                  if (heading) item.heading = heading;
                }
                if (/<title[^>]*>[^<]*(ログイン|sign.?in)/i.test(html))
                  throw new CollectionPause(
                    "Sign in to Study, then choose Resume.",
                  );
                await local.upload(
                  folder,
                  "original.html",
                  new Response(privateHtml(html, extracted.text)),
                  signal,
                );
                item.files = [`${folder}/original.html`];
                if (!extracted.text && !extracted.assets.length)
                  throw new Error(
                    "This page needs an unsupported interactive viewer. Import its document manually.",
                  );
                item.text =
                  item.kind === "report" && item.outline
                    ? `${item.outline}\n\n## Report page\n\n${extracted.text}`
                    : extracted.text;
                if (
                  (item.id.match(/-a\d+/g)?.length ?? 0) >= 8 &&
                  extracted.assets.length
                )
                  throw new Error(
                    "This viewer has more than eight nested attachments. Import the complete file manually.",
                  );
                const ancestors: string[] = [resolvedUrl];
                let parentId = item.id;
                while (/-a\d+$/.test(parentId)) {
                  parentId = parentId.replace(/-a\d+$/, "");
                  const parent = archive.items.find((i) => i.id === parentId);
                  if (parent) ancestors.push(await urlFor(parent));
                }
                if (linksToAncestor(extracted.assets, ancestors))
                  throw new Error(
                    "This viewer links back to itself. Import its complete PDF or Office file manually.",
                  );
                const childPrefix = item.id + "-a";
                const retainedIds = new Set(
                  extracted.assets.map((_, a) => childPrefix + a),
                );
                const oldChildren = new Map<string, ArchiveItem>();
                const extraRows = new Map<string, number>();
                const directId = (id: string) => {
                  const next = id.indexOf("-a", childPrefix.length);
                  return next === -1 ? id : id.slice(0, next);
                };
                archive.items = archive.items.filter((child) => {
                  const { id } = child;
                  if (!id.startsWith(childPrefix)) return true;
                  const key = directId(id);
                  if (!retainedIds.has(key)) return false;
                  // Match the first direct child. Count duplicates and descendants separately.
                  if (id === key && !oldChildren.has(id))
                    oldChildren.set(id, child);
                  else extraRows.set(key, (extraRows.get(key) ?? 0) + 1);
                  return true;
                });
                const originalLength = archive.items.length;
                let removed = 0;
                try {
                  for (const [a, url] of extracted.assets.entries()) {
                    const childId = `${item.id}-a${a}`;
                    const sourceIdentity = await documentSourceIdentity(url);
                    sourceCache.set(childId, Promise.resolve(url));
                    if (archive.items.length - removed >= 10000)
                      throw new Error(
                        "The collection exceeds 10,000 sources. Collect fewer chapters.",
                      );
                    const oldChild = oldChildren.get(childId);
                    if (oldChild?.sourceIdentity === sourceIdentity) continue;
                    if (oldChild) {
                      retainedIds.delete(childId);
                      removed += 1 + (extraRows.get(childId) ?? 0);
                    }
                    archive.items.push({
                      ...item,
                      id: childId,
                      kind: "document",
                      materialId: `${item.materialId}-a${a}`,
                      title: `${item.title} · Attachment`,
                      heading: undefined,
                      format: fileFormat(url),
                      order: item.order + (a + 1) / 100,
                      sourceUrl: privateSource(
                        url,
                        item.courseId,
                        item.chapterId,
                      ),
                      sourceIdentity,
                      status: "pending",
                      text: "",
                      files: [],
                      noteId: crypto.randomUUID(),
                      warning: undefined,
                    });
                  }
                } finally {
                  // Save partial progress on errors. Appended rows reuse the old IDs.
                  if (removed)
                    archive.items = archive.items.filter(
                      (child, index) =>
                        index >= originalLength ||
                        !child.id.startsWith(childPrefix) ||
                        retainedIds.has(directId(child.id)),
                    );
                }
                if (!item.text)
                  item.text = `This material contains ${extracted.assets.length} attached document(s), collected separately in full.`;
              } else {
                const filename = `original.${identified.extension}`;
                await local.upload(
                  folder,
                  filename,
                  new Response(blob),
                  signal,
                );
                item.files = [`${folder}/${filename}`];
                item.status = "extracting";
                await save();
                let pageNumber = 0;
                item.text = await extractDocument(file, {
                  signal,
                  progress: (s) => {
                    void progress(s);
                  },
                  recognize: async (image: HTMLCanvasElement | File) => {
                    const pageFolder = `${folder}-p${++pageNumber}`;
                    const raster =
                      image instanceof File
                        ? image
                        : await new Promise<Blob>((resolve, reject) =>
                            image.toBlob(
                              (b) =>
                                b
                                  ? resolve(b)
                                  : reject(
                                      new Error(
                                        "Could not render document image.",
                                      ),
                                    ),
                              "image/png",
                            ),
                          );
                    await local.upload(
                      pageFolder,
                      "page.png",
                      new Response(raster),
                      signal,
                    );
                    await local.call("ocr", {
                      job: pageFolder,
                      file: "page.png",
                    });
                    const result = await waitLocal(
                      local,
                      pageFolder,
                      signal,
                      progress,
                    );
                    return result.fallback
                      ? ""
                      : localText(local, pageFolder, result.file);
                  },
                });
                item.warning =
                  "Machine-extracted text. Review the original, especially tables, formulas and names.";
              }
            }
            signal.throwIfAborted();
            item.text = privateText(item.text);
            const noteId = item.noteId ?? `archive-${item.id}-${archive.id}`;
            const note = newNote({
              id: noteId,
              title: item.title.slice(0, 300),
              body: item.text,
              course: archive.title.slice(0, 200),
              sourceUrl: item.sourceUrl,
              kind: item.kind === "audio" ? "transcript" : "document",
            });
            // A previous attempt may have saved the note before its archive
            // checkpoint was persisted. Reuse it without replacing edits,
            // pinning, or archived state made while the collection was paused.
            await db.transaction("rw", db.notes, async () => {
              if (!(await db.notes.get(noteId))) await db.notes.add(note);
            });
            item.noteId = noteId;
            if (item.kind !== "audio")
              item.extractionVersion = DOCUMENT_EXTRACTION_VERSION;
            item.status = "done";
            await save();
          } catch (error) {
            const message = privateText(
              error instanceof Error ? error.message : "Collection failed.",
            );
            // The finished transcript stays; its handouts report the problem.
            if (!relist) {
              item.error = message;
              item.status = "error";
            }
            await save();
            if (
              signal.aborted ||
              error instanceof CollectionPause ||
              /Local |disk space/i.test(message)
            )
              throw error;
          }
        }
        job.status = "done";
        job.stage = "done";
        const missing = archive.items.filter(
          (i) => selected(i) && i.status !== "done",
        ).length;
        await progress(
          missing
            ? `Finished with ${missing} missing sources. Review them before copying a prompt.`
            : "Collection complete. Your report prompts are ready.",
        );
      } catch (error) {
        job.status = "paused";
        job.resumeAt = error instanceof CollectionPause ? error.resumeAt : 0;
        await progress(
          signal.aborted
            ? "Stopped. Completed sources are saved. Choose Resume when ready."
            : error instanceof Error
              ? error.message
              : "Collection paused.",
        );
      } finally {
        clearInterval(lease);
      }
    };
    if (options.locked) await collect(true);
    else
      await navigator.locks.request(
        "zenrich-collection",
        { ifAvailable: true },
        collect,
      );
  } finally {
    options.signal?.removeEventListener("abort", cancel);
    signal.removeEventListener("abort", disconnect);
    local.close();
    controllers.delete(id);
  }
}
