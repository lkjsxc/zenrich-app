import { DOCUMENT_EXTRACTION_VERSION } from "../core/document-formats";
import type { ArchiveItem, CourseArchive } from "./model";

export async function documentSourceIdentity(source: string) {
  const url = new URL(source);
  url.hash = "";
  // Keep document selectors such as ?id= and ?file=, but rotating access
  // signatures do not change the document's identity. Persist only the hash.
  for (const key of [...url.searchParams.keys()])
    if (
      /^(x-amz-|x-goog-|token$|signature$|sig$|expires$|policy$|key-pair-id$)/i.test(
        key,
      )
    )
      url.searchParams.delete(key);
  url.searchParams.sort();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(url.href),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Old HTML caches may only contain the first region. Keep their notes in
 * Library, but rebuild the source tree before using them in another answer. */
export function refreshDocumentExtraction(
  archive: CourseArchive,
  included: (item: ArchiveItem) => boolean,
) {
  const stale = archive.items.filter(
    (item) =>
      included(item) &&
      item.kind !== "audio" &&
      item.status === "done" &&
      item.extractionVersion !== DOCUMENT_EXTRACTION_VERSION,
  );
  const roots = stale.filter(
    (item) => !stale.some((other) => item.id.startsWith(other.id + "-a")),
  );
  archive.items = archive.items.filter(
    (item) => !roots.some((root) => item.id.startsWith(root.id + "-a")),
  );
  for (const item of roots) {
    item.status = "pending";
    item.text = "";
    item.noteId = crypto.randomUUID();
    item.extractionVersion = undefined;
    item.error = undefined;
    item.warning =
      "Re-reading the complete material with the updated extractor. Earlier notes remain in Library.";
  }
}
