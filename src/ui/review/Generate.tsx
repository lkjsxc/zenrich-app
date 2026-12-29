// Make cards from Library pages with AI. The request is shown in full before
// sending; the suggestions are only drafts until the student keeps them.
// This stays in the tile (not a dialog), so a page beside it stays visible
// during a long local run.
import { useState } from "react";
import { ArrowLeft, BookOpen, Search, Sparkles } from "lucide-react";
import { useApp } from "../context";
import {
  cardChoice,
  cardProfile,
  cardWhere,
  deckContext,
  deckProvider,
  generateCards,
  type CardWhere,
} from "../../ai/cards";
import { isLocalProvider, localSupported } from "../../ai/local-provider";
import { addCards } from "../../core/review";
import { AiActions, AiDestination, RequestPreview, useAiRun } from "../AiRun";
import { Segmented, languages } from "../Summary";
import { Field, PageTitle, Message } from "../shared";
import { useHeld, useRun } from "../../ai/runs";
import { DeckSelect } from "./dialogs";
import {
  setDrafts,
  show,
  useDrafts,
  type DeckKey,
  type Draft,
  type Origin,
} from "./model";

const counts = [
  { id: "5", name: "5" },
  { id: "10", name: "10" },
  { id: "20", name: "20" },
] as const;
type Count = (typeof counts)[number]["id"];
type Language = (typeof languages)[number]["id"];
const MAX_SOURCES = 6;
const KEY = "zenrich-card-maker";

/**
 * The last Make cards choices; Settings reads `where` to show the route.
 * `where` is remembered only while Settings names an online service.
 */
export function loadCardChoice(): {
  count: Count;
  language: Language;
  where?: CardWhere;
} {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      count: counts.some((c) => c.id === s.count) ? s.count : "10",
      language: languages.some((l) => l.id === s.language) ? s.language : "",
      where: s.where === "local" || s.where === "online" ? s.where : undefined,
    };
  } catch {
    return { count: "10", language: "" };
  }
}

export function Generate({
  deck,
  back,
  pages = [],
  seed,
}: {
  deck: DeckKey;
  back: "decks" | "deck" | Origin;
  pages?: string[];
  seed?: number;
}) {
  const { notes, settings, decks, openInLibrary, go } = useApp();
  const drafts = useDrafts();
  const [choice, setChoice] = useState(loadCardChoice);
  // A choice made on this visit. With This computer chosen in Settings, an
  // online pick lasts only for this visit, so the next one cannot send pages
  // online without the student choosing that again.
  const [picked, setPicked] = useState<CardWhere>();
  const settingsLocal = isLocalProvider(settings.provider);
  const update = (next: Partial<typeof choice>) => {
    const value = { ...choice, ...next };
    if (settingsLocal) value.where = choice.where;
    setChoice(value);
    try {
      localStorage.setItem(KEY, JSON.stringify(value));
    } catch {}
  };
  const pick = (where: CardWhere) => {
    setPicked(where);
    update({ where });
  };
  const online = deckProvider(settings);
  const local = localSupported();
  // The Settings choice unless the student picks the other one here.
  // On return to a running request, what is shown is where that one went.
  const running = useRun("cards");
  const chosen = running
    ? running.local
      ? "local"
      : "online"
    : cardChoice(settings, choice.where, picked);
  const where = cardWhere(chosen, !!online, local);
  const profile = cardProfile(settings, chosen, local);
  const ai = useAiRun("cards", profile?.provider);
  const [selected, setSelected] = useHeld(
    `cards-pages:${seed ?? ""}`,
    pages.slice(0, MAX_SOURCES),
  );
  const [filter, setFilter] = useState("");
  const usable = notes.filter((n) => n.body.trim());
  const needle = filter.trim().toLowerCase();
  const listed = needle
    ? usable.filter(
        (n) =>
          n.title.toLowerCase().includes(needle) ||
          n.course.toLowerCase().includes(needle),
      )
    : usable;
  const sources = selected
    .map((id) => usable.find((n) => n.id === id))
    .filter((n) => n !== undefined);
  const options = {
    count: Number(choice.count),
    language: choice.language || undefined,
  };
  const context = profile && deckContext(profile, sources, options);
  // From a page, going back leaves Review at its deck list for next time.
  const leave = () => {
    show(back === "deck" ? { kind: "deck", deck } : { kind: "decks" });
    if (typeof back !== "object") return;
    if (back.place === "library") openInLibrary(back.page);
    else go(back.place);
  };
  const backLabel =
    typeof back === "object"
      ? back.place === "library"
        ? "Back to page"
        : "Back to Lectures"
      : back === "deck"
        ? "Back to deck"
        : "Decks";

  return (
    <>
      <button className="button quiet back-link" onClick={leave}>
        <ArrowLeft size={16} />
        {backLabel}
      </button>
      <PageTitle
        title="Make cards from pages"
        description="AI suggests cards from the pages you choose, each quoting its source. Nothing is added until you keep it."
      />
      {drafts.length > 0 && (
        <DraftList drafts={drafts} deck={deck} decks={decks.length > 0} />
      )}
      <div className="generate-layout">
        <section className="panel generate-panel" aria-labelledby="gen-how">
          <h2 id="gen-how">How to make them</h2>
          <div className="summary-choices">
            <Segmented
              label="Cards"
              value={choice.count}
              options={counts}
              disabled={ai.busy}
              onChange={(count) => update({ count })}
            />
            <Segmented
              label="Language"
              value={choice.language}
              options={languages}
              disabled={ai.busy}
              onChange={(language) => update({ language })}
            />
          </div>
          <fieldset className="choice-list where" disabled={ai.busy}>
            <legend>Made by</legend>
            <label>
              <input
                type="radio"
                name="where"
                checked={where === "online"}
                disabled={!online}
                onChange={() => pick("online")}
              />
              <span>
                {online ? online.provider.model : "Online service"}
                <small>
                  {!online
                    ? "Not set up. Add one in Settings → AI and transcription."
                    : settingsLocal
                      ? "Sends the chosen pages online for this visit only. Fast; its charges and data policy apply."
                      : "The online service from Settings. Fast; its charges and data policy apply."}
                </small>
              </span>
            </label>
            {local && (
              <label>
                <input
                  type="radio"
                  name="where"
                  checked={where === "local"}
                  onChange={() => pick("local")}
                />
                <span>
                  This computer
                  <small>
                    {settingsLocal ? "As chosen in Settings. " : ""}Private and
                    free, but slow: 10 cards can take several minutes.
                  </small>
                </span>
              </label>
            )}
          </fieldset>
          {profile && context ? (
            <>
              <RequestPreview
                provider={profile.provider}
                prompt={context.prompt}
                instruction={context.instruction}
              />
              <AiDestination
                ai={ai}
                shares={
                  sources.length === 1
                    ? "the full page"
                    : "the full selected pages"
                }
              />
              {context.error && sources.length > 0 && (
                <Message role="alert" text={context.error} />
              )}
              <AiActions
                ai={ai}
                label="Make cards"
                icon={<Sparkles size={16} />}
                disabled={!sources.length || !!context.error}
                hint={
                  sources.length
                    ? `Asks for up to ${options.count} cards from ${sources.length} ${sources.length === 1 ? "page" : "pages"}.`
                    : "Choose at least one page."
                }
                onSend={() =>
                  void ai.start(async (signal) => {
                    const made = await generateCards(
                      profile,
                      sources,
                      signal,
                      options,
                    );
                    signal.throwIfAborted();
                    // After the ones still to be added or discarded.
                    setDrafts((now) => [
                      ...now,
                      ...made.map((d) => ({
                        ...d,
                        key: crypto.randomUUID(),
                        keep: true,
                      })),
                    ]);
                  }, "Try fewer cards or a shorter page.")
                }
              />
            </>
          ) : (
            <p className="muted small" role="status">
              {online || local
                ? "Choose who makes the cards."
                : "Set up an online service in Settings to make cards."}
            </p>
          )}
        </section>
        <section className="panel sources-panel" aria-labelledby="gen-sources">
          <div className="panel-heading">
            <h2 id="gen-sources">Pages</h2>
            <span className="pill">
              {sources.length}/{MAX_SOURCES}
            </span>
          </div>
          {usable.length > 8 && (
            <label className="card-search inset">
              <Search size={16} aria-hidden />
              <input
                type="search"
                placeholder="Find a page"
                aria-label="Find a page"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </label>
          )}
          <div className="source-list">
            {listed.map((n) => (
              <label key={n.id} className="source-row">
                <input
                  type="checkbox"
                  checked={selected.includes(n.id)}
                  disabled={
                    ai.busy ||
                    (!selected.includes(n.id) && sources.length >= MAX_SOURCES)
                  }
                  onChange={(e) =>
                    setSelected(
                      e.target.checked
                        ? [...selected, n.id]
                        : selected.filter((id) => id !== n.id),
                    )
                  }
                />
                <span>
                  <strong>{n.title}</strong>
                  <small>{n.course || n.kind}</small>
                </span>
              </label>
            ))}
            {!usable.length && (
              <p className="inset muted">
                Save a lecture transcript or reading in Library first.
              </p>
            )}
            {usable.length > 0 && !listed.length && (
              <p className="inset muted">No pages match.</p>
            )}
          </div>
        </section>
      </div>
    </>
  );
}

/** The suggestions: edit, drop, then add the kept ones to a deck. */
function DraftList({
  drafts,
  deck,
  decks,
}: {
  drafts: Draft[];
  deck: DeckKey;
  decks: boolean;
}) {
  const { run, openInLibrary, decks: all } = useApp();
  // Start in the deck named after the cards' course, when there is one.
  const [target, setTarget] = useState(
    () =>
      (typeof deck === "string"
        ? deck
        : all.find((d) => d.name === drafts[0]?.course)?.id) ?? "",
  );
  const kept = drafts.filter((d) => d.keep);
  const edit = (key: string, patch: Partial<Draft>) =>
    setDrafts(drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const n = `${kept.length} ${kept.length === 1 ? "card" : "cards"}`;
  return (
    <section className="panel drafts-panel" aria-labelledby="drafts-heading">
      <div className="panel-heading">
        <div>
          <h2 id="drafts-heading">
            {drafts.length} suggested {drafts.length === 1 ? "card" : "cards"}
          </h2>
          <p className="muted small">
            Check each against its source. Edit or untick any before adding.
          </p>
        </div>
      </div>
      <ol className="draft-list">
        {drafts.map((d, i) => (
          <li key={d.key} className={"draft" + (d.keep ? "" : " dropped")}>
            <label className="draft-keep">
              <input
                type="checkbox"
                checked={d.keep}
                onChange={(e) => edit(d.key, { keep: e.target.checked })}
              />
              <span className="sr-only">Keep card {i + 1}</span>
            </label>
            <div className="draft-fields">
              <textarea
                aria-label={`Question ${i + 1}`}
                value={d.front}
                rows={1}
                maxLength={5000}
                onChange={(e) => edit(d.key, { front: e.target.value })}
              />
              <textarea
                aria-label={`Answer ${i + 1}`}
                value={d.back}
                rows={2}
                maxLength={10000}
                onChange={(e) => edit(d.key, { back: e.target.value })}
              />
              {d.citation && (
                <figure className="review-citation compact">
                  <blockquote>{d.citation.quote}</blockquote>
                  <figcaption>
                    {d.citation.noteId ? (
                      <button
                        className="text-link"
                        onClick={() => openInLibrary(d.citation!.noteId!)}
                      >
                        <BookOpen size={14} />
                        {d.citation.title}
                      </button>
                    ) : (
                      d.citation.title
                    )}
                  </figcaption>
                </figure>
              )}
            </div>
          </li>
        ))}
      </ol>
      <div className="drafts-footer">
        {decks && (
          <Field label="Add to">
            <DeckSelect value={target} onChange={setTarget} decks={all} />
          </Field>
        )}
        <div className="button-row">
          <button
            className="button primary"
            disabled={!kept.length}
            onClick={async () => {
              const clean = kept.map(({ key: _k, keep: _keep, ...d }) => ({
                ...d,
                front: d.front.trim(),
                back: d.back.trim(),
              }));
              if (
                await run(
                  () => addCards(clean, target || undefined),
                  `${n} added.`,
                )
              ) {
                // A running request may have suggested more meanwhile.
                const shown = new Set(drafts.map((d) => d.key));
                setDrafts((now) => now.filter((d) => !shown.has(d.key)));
                show({ kind: "deck", deck: target || null });
              }
            }}
          >
            Add {n}
          </button>
          <button
            className="button quiet"
            onClick={() => {
              if (confirm("Discard these suggestions?")) setDrafts([]);
            }}
          >
            Discard
          </button>
        </div>
      </div>
    </section>
  );
}
