import { useLiveQuery } from "dexie-react-hooks";
import { db } from "../core/db";
import { siteOf } from "../core/browser-tabs";
import { useUniversityBrowser } from "../ui/browser-state";
import type { ChatFocus } from "./chat";

/** "/courses/12/chapters/34…" → its course and chapter IDs. */
export function studyPlace(address: string) {
  const m = address.match(
    /^https:\/\/(?:www\.)?nnn\.ed\.nico\/courses\/(\d+)(?:\/chapters\/(\d+))?/,
  );
  return m ? { course: m[1], chapter: m[2] } : undefined;
}

/**
 * The lecture the student has open: the shown Study tab (else the first
 * one), mapped to its collected Library pages, the chapter's first.
 */
export function useChatFocus(): ChatFocus | undefined {
  const browser = useUniversityBrowser();
  const study = browser.tabs.filter((t) => siteOf(t.address) === "study");
  const tab = study.find((t) => t.label === browser.active) ?? study[0];
  const place = tab ? studyPlace(tab.address) : undefined;
  return useLiveQuery(async () => {
    if (!place) return undefined;
    const archives = await db.courseArchives
      .where("courseId")
      .equals(place.course)
      .toArray();
    const items = archives
      .flatMap((a) => a.items)
      .filter((i) => i.noteId && i.status === "done")
      .sort(
        (a, b) =>
          Number(b.chapterId === place.chapter) -
            Number(a.chapterId === place.chapter) || a.order - b.order,
      );
    const archive = archives[0];
    const chapter = archive?.chapters.find((c) => c.id === place.chapter);
    const label =
      [archive?.title, chapter?.title].filter(Boolean).join(" · ") ||
      tab!.title ||
      "ZEN Study";
    return {
      label,
      noteIds: [...new Set(items.map((i) => i.noteId!))].slice(0, 60),
    };
  }, [place?.course, place?.chapter, tab?.title]);
}
