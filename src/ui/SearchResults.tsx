// Library → search: the passages found, grouped by page. Each one opens its
// page at that place. Pages with the words come first; passages that say it in
// other words follow under their own heading.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { NotebookPen } from "lucide-react";
import type { Note } from "../core/schema";
import { placeAt, search, useIndexStatus, type Hit } from "../search";
import { MeaningOffer } from "./MeaningSearch";
import { arrange, excerpt, place, type PageHits } from "./search-text";
import { Empty } from "./shared";

export type Spot = { start: number; end: number };
type Found = { query: string; first: Hit[]; latest: Hit[]; done: boolean };

function useSearch(query: string, notes: readonly Note[], hidden: boolean) {
  const [found, setFound] = useState<Found>();
  const { at } = useIndexStatus();
  const ready = at === "ready";
  const finished = useRef<unknown[]>([]);
  useEffect(() => {
    // Behind an open page the results wait. They are searched again on the
    // way back only when something changed.
    const now = [query, notes, ready];
    if (hidden || now.every((v, i) => v === finished.current[i])) return;
    const control = new AbortController();
    const timer = setTimeout(async () => {
      let first: Hit[] | undefined;
      let latest: Hit[] = [];
      try {
        for await (const hits of search(query, {
          limit: 60,
          signal: control.signal,
        })) {
          const words = (first ??= hits);
          latest = hits;
          // The same search again: keep what was found by meaning meanwhile.
          setFound((was) => ({
            query,
            first: words,
            latest: hits === words && was?.query === query ? was.latest : hits,
            done: false,
          }));
        }
      } catch {
        if (control.signal.aborted) return;
        first ??= [];
      }
      if (control.signal.aborted) return;
      finished.current = now;
      setFound({ query, first: first ?? [], latest, done: true });
    }, 120);
    return () => {
      clearTimeout(timer);
      control.abort();
    };
  }, [query, notes, ready, hidden]);
  return found;
}

const SHOWN = 2;
const PAGES = 50;
type Open = (id: string, spot?: Spot) => void;

function Passage({
  hit,
  note,
  query,
  focus,
  onOpen,
}: {
  hit: Hit;
  note?: Note;
  query: string;
  focus: boolean;
  onOpen: Open;
}) {
  const { pieces, spot } = useMemo(() => excerpt(hit, query), [hit, query]);
  const at = hit.start + (spot?.start ?? 0);
  const where = place(note ? placeAt(note, at) : hit);
  return (
    <button
      type="button"
      autoFocus={focus}
      className="search-passage"
      onClick={() =>
        onOpen(hit.noteId, spot && { start: at, end: hit.start + spot.end })
      }
    >
      {where && <span className="search-place">{where}</span>}
      <span className="search-text">
        {pieces.map((p, i) =>
          p.mark ? <mark key={i}>{p.text}</mark> : p.text,
        )}
      </span>
    </button>
  );
}

function Page({
  page,
  note,
  query,
  onOpen,
}: {
  page: PageHits;
  note?: Note;
  query: string;
  onOpen: Open;
}) {
  const [all, setAll] = useState(false);
  const { title, course, kind } = page.hits[0];
  const passages = page.hits.filter((h) => h.text.trim());
  const rest = passages.length - SHOWN;
  return (
    <li className="search-page">
      <button
        type="button"
        className="search-title"
        onClick={() => onOpen(page.noteId)}
      >
        <strong>{title}</strong>
        <small>
          {course || "Unsorted"} · {kind}
        </small>
      </button>
      {(all ? passages : passages.slice(0, SHOWN)).map((h, i) => (
        <Passage
          key={h.id}
          hit={h}
          note={note}
          query={query}
          focus={all && i === SHOWN}
          onOpen={onOpen}
        />
      ))}
      {rest > 0 && !all && (
        <button
          type="button"
          className="text-link search-more"
          onClick={() => setAll(true)}
        >
          {rest} more on this page
        </button>
      )}
    </li>
  );
}

export function SearchResults({
  query,
  notes,
  hidden,
  onOpen,
}: {
  query: string;
  notes: readonly Note[];
  /** A page is open in front. The list stays as it was for the way back. */
  hidden: boolean;
  onOpen: Open;
}) {
  const found = useSearch(query, notes, hidden);
  const root = useRef<HTMLDivElement>(null);
  const left = useRef<{ from: HTMLElement; box: Element; top: number }>(
    undefined,
  );
  useLayoutEffect(() => {
    if (hidden || !left.current) return;
    const { from, box, top } = left.current;
    left.current = undefined;
    // Typing in the search field also closes the page; the field keeps focus.
    if (document.activeElement instanceof HTMLInputElement) return;
    from.focus({ preventScroll: true });
    box.scrollTop = top;
  }, [hidden]);
  const open: Open = (id, spot) => {
    const box =
      root.current?.closest(".tile-scroll") ?? document.scrollingElement;
    if (box && document.activeElement instanceof HTMLElement)
      left.current = {
        from: document.activeElement,
        box,
        top: box.scrollTop,
      };
    onOpen(id, spot);
  };
  const byId = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const [more, setMore] = useState({ query, pages: PAGES });
  const most = more.query === query ? more.pages : PAGES;
  const { at } = useIndexStatus();
  const { words, meaning } = useMemo(
    () =>
      found
        ? arrange(found.first, found.latest, found.query)
        : { words: [], meaning: [] },
    [found],
  );
  if (!found) return null;
  const pages = new Set([...words, ...meaning].map((p) => p.noteId)).size;
  const looking = !found.done && at !== "off" && at !== "failed";
  const list = (pages: PageHits[]) => (
    <ul className="panel search-pages">
      {pages.slice(0, most).map((p) => (
        <Page
          key={`${found.query}:${p.noteId}`}
          page={p}
          note={byId.get(p.noteId)}
          query={found.query}
          onOpen={open}
        />
      ))}
    </ul>
  );
  return (
    <div className="search-results" ref={root} hidden={hidden}>
      <p className="muted small list-count" role="status">
        {pages
          ? `Found on ${pages} of ${notes.length} pages. Select a passage to open it there.`
          : "No page has these words."}
        {looking && " Looking for the same meaning in other words…"}
      </p>
      {words.length > 0 && list(words)}
      {words.length > most && (
        <button
          type="button"
          className="text-link search-more"
          onClick={() => setMore({ query, pages: most + PAGES })}
        >
          Show more pages ({(words.length - most).toLocaleString()} left)
        </button>
      )}
      {meaning.length > 0 && (
        <section aria-labelledby="search-meaning">
          <h2 id="search-meaning">In other words</h2>
          <p className="muted small">
            These passages are close in meaning to your search.
          </p>
          {list(meaning)}
        </section>
      )}
      {!pages && !looking && (
        <section className="panel">
          <Empty icon={NotebookPen} title="No pages match yet.">
            Try another word, course name or phrase.
          </Empty>
        </section>
      )}
      <MeaningOffer />
    </div>
  );
}
