// Library → search: the passages found, grouped by page. Each one opens its
// page at that place. Pages with the words come first; passages that say it in
// other words follow under their own heading.
import { useEffect, useMemo, useState } from "react";
import { NotebookPen } from "lucide-react";
import type { Note } from "../core/schema";
import { search, useIndexStatus, type Hit } from "../search";
import { MeaningOffer } from "./MeaningSearch";
import { arrange, excerpt, place, type PageHits } from "./search-text";
import { Empty } from "./shared";

export type Spot = { start: number; end: number };
type Found = { query: string; first: Hit[]; latest: Hit[]; done: boolean };

function useSearch(query: string, notes: readonly Note[]) {
  const [found, setFound] = useState<Found>();
  const { at } = useIndexStatus();
  const ready = at === "ready";
  useEffect(() => {
    const control = new AbortController();
    const timer = setTimeout(async () => {
      let first: Hit[] | undefined;
      try {
        for await (const hits of search(query, {
          limit: 60,
          signal: control.signal,
        })) {
          first ??= hits;
          setFound({ query, first, latest: hits, done: false });
        }
      } catch {
        if (control.signal.aborted) return;
        first ??= [];
      }
      if (!control.signal.aborted)
        setFound((now) => ({
          query,
          first: first ?? [],
          latest: now?.query === query ? now.latest : [],
          done: true,
        }));
    }, 120);
    return () => {
      clearTimeout(timer);
      control.abort();
    };
  }, [query, notes, ready]);
  return found;
}

const SHOWN = 2;

function Passage({
  hit,
  query,
  onOpen,
}: {
  hit: Hit;
  query: string;
  onOpen: (id: string, spot?: Spot) => void;
}) {
  const where = place(hit);
  const [from, to] = hit.marks[0] ?? [0, hit.text.length];
  return (
    <button
      type="button"
      className="search-passage"
      onClick={() =>
        onOpen(
          hit.noteId,
          hit.text
            ? { start: hit.start + from, end: hit.start + to }
            : undefined,
        )
      }
    >
      {where && <span className="search-place">{where}</span>}
      <span className="search-text">
        {excerpt(hit, query).map((p, i) =>
          p.mark ? <mark key={i}>{p.text}</mark> : p.text,
        )}
      </span>
    </button>
  );
}

function Page({
  page,
  query,
  onOpen,
}: {
  page: PageHits;
  query: string;
  onOpen: (id: string, spot?: Spot) => void;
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
      {(all ? passages : passages.slice(0, SHOWN)).map((h) => (
        <Passage key={h.id} hit={h} query={query} onOpen={onOpen} />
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
  onOpen,
}: {
  query: string;
  notes: readonly Note[];
  onOpen: (id: string, spot?: Spot) => void;
}) {
  const found = useSearch(query, notes);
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
      {pages.map((p) => (
        <Page
          key={`${found.query}:${p.noteId}`}
          page={p}
          query={found.query}
          onOpen={onOpen}
        />
      ))}
    </ul>
  );
  return (
    <div className="search-results">
      <p className="muted small list-count" role="status">
        {pages
          ? `Found on ${pages} of ${notes.length} pages.`
          : looking
            ? "No page has these words."
            : ""}
        {looking && " Looking for the same meaning in other words…"}
      </p>
      {words.length > 0 && list(words)}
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
