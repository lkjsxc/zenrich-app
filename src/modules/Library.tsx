import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
} from "react";
import {
  Plus,
  Search,
  NotebookPen,
  Pin,
  Trash2,
  Download,
  Save,
  ArrowLeft,
  Archive,
  ListChecks,
  Layers3,
} from "lucide-react";
import { useApp } from "../ui/context";
import {
  PageTitle,
  Empty,
  Field,
  IconButton,
  ExternalLink,
} from "../ui/shared";
import { db, newNote, removeNote } from "../core/db";
import { saveNoteFields } from "../core/note-editing";
import type { Note } from "../core/schema";
import { safeUrl } from "../core/domain";
import { download } from "../core/portable";
import { DocumentImport } from "../ui/DocumentImport";
import { SourceSummary } from "../ui/Summary";
import { SearchResults, type Spot } from "../ui/SearchResults";
import { spotBox, type SpotBox } from "../ui/text-spot";
import { useHeld } from "../ai/runs";
import { makeCardsFrom } from "../ui/review/model";

function Editor({
  note,
  spot,
  searching,
  onBack,
}: {
  note: Note;
  /** The passage a search found: scrolled to and shaded until the first edit. */
  spot?: Spot;
  /** Search results wait behind this page. */
  searching: boolean;
  onBack: () => void;
}) {
  const { run, notify, settings, go } = useApp(),
    [draft, updateDraft] = useState(note),
    [summary, setSummary] = useHeld(`page-summary:${note.id}`, false);
  const body = useRef<HTMLTextAreaElement>(null);
  const [shade, setShade] = useState<SpotBox>();
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || !spot) return setShade(undefined);
    const box = spotBox(el, spot);
    setShade(box);
    el.scrollTop = Math.max(0, box.top - el.clientHeight / 3);
    // The caret waits at the passage. Nothing is selected, so a stray key
    // cannot replace it.
    el.setSelectionRange(spot.start, spot.start);
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "center" });
  }, [spot]);
  const pending = useRef<Note | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = useCallback(async () => {
    const value = pending.current;
    if (!value) return;
    pending.current = undefined;
    try {
      await saveNoteFields(value);
    } catch (error) {
      pending.current ??= value;
      throw error;
    }
  }, []);
  const setDraft = (value: Note) => {
    updateDraft(value);
    pending.current = value;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void run(flush);
    }, 600);
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      void flush().catch(() =>
        notify(
          "Your last edit could not be saved. Check available device storage.",
        ),
      );
    },
    [flush, notify],
  );
  const dirty =
    draft.title !== note.title ||
    draft.body !== note.body ||
    draft.course !== note.course ||
    draft.sourceUrl !== note.sourceUrl;
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [dirty]);
  return (
    <section className="panel note-editor">
      <div className="editor-toolbar">
        <button
          className="button quiet"
          autoFocus={searching && !spot}
          onClick={async () => {
            if (await run(flush)) onBack();
          }}
        >
          <ArrowLeft size={16} />
          {searching ? "Back to results" : "All pages"}
        </button>
        <div className="button-row">
          <span className="muted small">
            {dirty ? "Saving on this device…" : "Saved on this device"}
          </span>
          <button
            className="button quiet"
            aria-expanded={summary}
            onClick={() => setSummary(!summary)}
          >
            <ListChecks size={16} />
            Summarize
          </button>
          {settings.modules.includes("review") && (
            <button
              className="button quiet"
              disabled={!draft.body.trim()}
              title={
                draft.body.trim() ? undefined : "This page has no text yet."
              }
              onClick={async () => {
                if (!(await run(flush))) return;
                makeCardsFrom({ place: "library", page: note.id });
                go("review");
              }}
            >
              <Layers3 size={16} />
              Make cards
            </button>
          )}
          {/* The icons wrap together on a narrow window. */}
          <span className="button-row">
            <IconButton
              label={note.pinned ? "Unpin note" : "Pin note"}
              onClick={() =>
                run(() => db.notes.update(note.id, { pinned: !note.pinned }))
              }
            >
              <Pin size={17} fill={note.pinned ? "currentColor" : "none"} />
            </IconButton>
            <IconButton
              label="Export Markdown"
              onClick={() =>
                run(() =>
                  download(
                    draft.title.replace(/[^\p{L}\p{N} -]/gu, "_") + ".md",
                    `# ${draft.title}\n\n${draft.body}\n\n${safeUrl(draft.sourceUrl)}`,
                    "text/markdown",
                  ),
                )
              }
            >
              <Download size={17} />
            </IconButton>
            <IconButton
              label="Archive page"
              onClick={async () => {
                if (
                  await run(async () => {
                    await flush();
                    await db.notes.update(note.id, { archivedAt: Date.now() });
                  }, "Page archived.")
                )
                  onBack();
              }}
            >
              <Archive size={17} />
            </IconButton>
            <IconButton
              label="Delete page"
              onClick={() => {
                if (confirm("Delete this page and its local search index?"))
                  void run(async () => {
                    await removeNote(note.id);
                    onBack();
                  });
              }}
            >
              <Trash2 size={17} />
            </IconButton>
          </span>
        </div>
      </div>
      {summary && (
        <SourceSummary
          source={draft}
          course={draft.course}
          onClose={() => setSummary(false)}
        />
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await run(flush, "Page saved.");
        }}
      >
        <input
          className="note-title"
          aria-label="Page title"
          required
          maxLength={300}
          value={draft.title}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        />
        <div className="form-row">
          <Field label="Course or area">
            <input
              value={draft.course}
              maxLength={200}
              onChange={(e) => setDraft({ ...draft, course: e.target.value })}
              placeholder="Connect this page to a course"
            />
          </Field>
          <Field label="Source link">
            <input
              type="url"
              maxLength={2000}
              value={draft.sourceUrl}
              onChange={(e) =>
                setDraft({ ...draft, sourceUrl: e.target.value })
              }
              placeholder="https://…"
            />
          </Field>
        </div>
        {safeUrl(note.sourceUrl) && (
          <ExternalLink href={safeUrl(note.sourceUrl)}>
            Open original source
          </ExternalLink>
        )}
        <textarea
          ref={body}
          className={"note-body" + (shade ? " found" : "")}
          style={
            shade && {
              backgroundPosition: `0 ${shade.top}px`,
              backgroundSize: `100% ${shade.height}px`,
            }
          }
          aria-label="Page content"
          value={draft.body}
          maxLength={2000000}
          onChange={(e) => {
            setShade(undefined);
            setDraft({ ...draft, body: e.target.value });
          }}
          placeholder="A thought, a question, a connection… Markdown is welcome here."
        />
        <div className="editor-footer">
          <span>
            {draft.body.length.toLocaleString()} characters · {note.kind}
          </span>
          <button className="button primary">
            <Save size={16} />
            Save page
          </button>
        </div>
      </form>
    </section>
  );
}
export function Library() {
  const { notes, query, setQuery, run, noteId, spot, openNote } = useApp(),
    selected = noteId,
    setSelected = openNote;
  const active = notes.find((n) => n.id === selected);
  const visible = [...notes].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned),
  );
  return (
    <>
      <PageTitle
        title="Library"
        description="Find and edit notes, readings, and saved materials."
        action={
          <div className="button-row">
            <button
              className="button primary"
              onClick={() =>
                void run(async () => {
                  const n = newNote();
                  await db.notes.add(n);
                  setSelected(n.id);
                })
              }
            >
              <Plus size={16} />
              New page
            </button>
          </div>
        }
      />
      {active ? (
        <Editor
          key={active.id}
          note={active}
          spot={spot}
          searching={!!query.trim()}
          onBack={() => setSelected(null)}
        />
      ) : (
        <>
          <div className="section-toolbar">
            <label className="search-field library-search">
              <Search size={18} />
              <input
                aria-label="Filter pages"
                placeholder="Search by title, course, or content…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                }}
              />
            </label>
            <DocumentImport onImported={(n) => setSelected(n.id)} />
          </div>
          {!query.trim() && (
            <p className="muted small list-count" role="status">
              {notes.length} {notes.length === 1 ? "page" : "pages"}
            </p>
          )}
          {query.trim() ? null : visible.length ? (
            <section className="panel library-list">
              {visible.map((n) => (
                <button
                  className="library-row"
                  key={n.id}
                  onClick={() => setSelected(n.id)}
                >
                  <span className="document-icon">
                    <NotebookPen size={21} />
                  </span>
                  <span className="library-row-body">
                    <strong>
                      {n.title}
                      {n.pinned && <Pin size={13} />}
                    </strong>
                    <p>
                      {n.body.slice(0, 100) ||
                        "A fresh page, ready for an idea."}
                    </p>
                    <small>
                      {n.course || "Unsorted"} <span>·</span> {n.kind}
                    </small>
                  </span>
                  <span className="muted small">
                    {new Date(n.updatedAt).toLocaleDateString("en", {
                      month: "short",
                      day: "numeric",
                    })}
                  </span>
                </button>
              ))}
            </section>
          ) : (
            <section className="panel">
              <Empty icon={NotebookPen} title="A home for your ideas.">
                Start a page, import a reading, or use Save to Library while
                reading a Study or Portal tab.
              </Empty>
            </section>
          )}
        </>
      )}
      {query.trim() && (
        <SearchResults
          query={query.trim()}
          notes={notes}
          hidden={!!active}
          onOpen={openNote}
        />
      )}
    </>
  );
}
