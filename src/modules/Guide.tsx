import { Fragment, useMemo, useRef, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Search } from "lucide-react";
import { useHeld } from "../ai/runs";
import {
  guide,
  parseBlocks,
  type Block,
  type GuideLanguage,
  type GuidePage,
} from "../ui/guide";

/** **bold**, `key` and [text](#page). Everything else is plain text. */
function inline(text: string, open: (slug: string) => void): ReactNode[] {
  return text
    .split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(#[a-z]+\))/)
    .map((part, i) => {
      if (part.startsWith("**"))
        return <strong key={i}>{part.slice(2, -2)}</strong>;
      if (part.startsWith("`")) return <kbd key={i}>{part.slice(1, -1)}</kbd>;
      const link = /^\[([^\]]+)\]\(#([a-z]+)\)$/.exec(part);
      if (link)
        return (
          <button
            key={i}
            type="button"
            className="guide-link"
            onClick={() => open(link[2])}
          >
            {link[1]}
          </button>
        );
      return <Fragment key={i}>{part}</Fragment>;
    });
}

function BlockView({
  block: b,
  open,
}: {
  block: Block;
  open: (slug: string) => void;
}) {
  switch (b.kind) {
    case "h2":
      return <h2 id={b.id}>{inline(b.text, open)}</h2>;
    case "h3":
      return <h3 id={b.id}>{inline(b.text, open)}</h3>;
    case "p":
      return <p>{inline(b.text, open)}</p>;
    case "ul":
    case "ol": {
      const List = b.kind;
      return (
        <List>
          {b.items.map((item, i) => (
            <li key={i}>{inline(item, open)}</li>
          ))}
        </List>
      );
    }
    case "table":
      return (
        <div className="guide-table">
          <table>
            <thead>
              <tr>
                {b.head.map((c, i) => (
                  <th key={i}>{inline(c, open)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((c, j) => (
                    <td key={j}>{inline(c, open)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** Grabbing a tab and dropping it on a tile's edge, drawn. */
function SplitFigure({ language }: { language: GuideLanguage }) {
  const text =
    language === "ja"
      ? ["タブをつかむ", "端へ運ぶ", "そこで分割される"]
      : ["Grab a tab", "Carry it to an edge", "The tile splits there"];
  return (
    <ol className="guide-split">
      {text.map((caption, i) => (
        <li key={caption}>
          <svg viewBox="0 0 160 100" aria-hidden="true">
            <rect className="win" x="1" y="1" width="158" height="98" rx="6" />
            {i < 2 ? (
              <>
                <rect
                  className="tab"
                  x="8"
                  y="7"
                  width="42"
                  height="13"
                  rx="3"
                />
                <rect
                  className={i ? "tab gone" : "tab held"}
                  x="54"
                  y="7"
                  width="42"
                  height="13"
                  rx="3"
                />
                <rect
                  className="body"
                  x="8"
                  y="25"
                  width="144"
                  height="67"
                  rx="3"
                />
              </>
            ) : (
              <>
                <rect
                  className="tab"
                  x="8"
                  y="7"
                  width="42"
                  height="13"
                  rx="3"
                />
                <rect
                  className="body"
                  x="8"
                  y="25"
                  width="70"
                  height="67"
                  rx="3"
                />
                <rect
                  className="tab held"
                  x="82"
                  y="7"
                  width="42"
                  height="13"
                  rx="3"
                />
                <rect
                  className="body new"
                  x="82"
                  y="25"
                  width="70"
                  height="67"
                  rx="3"
                />
              </>
            )}
            {i === 1 && (
              <>
                <rect
                  className="drop"
                  x="80"
                  y="25"
                  width="72"
                  height="67"
                  rx="3"
                />
                <rect
                  className="tab held"
                  x="104"
                  y="50"
                  width="42"
                  height="13"
                  rx="3"
                />
              </>
            )}
            {i < 2 && (
              <path
                className="hand"
                transform={i ? "translate(126 57)" : "translate(76 14)"}
                d="M0 0v15l4-3.5 3 6.5 3-1.5-3-6H12z"
              />
            )}
          </svg>
          <span>{caption}</span>
        </li>
      ))}
    </ol>
  );
}

const words = {
  en: {
    contents: "Guide pages",
    search: "Search the guide",
    none: "No page contains these words.",
    results: "Pages with these words",
    language: "Guide language",
  },
  ja: {
    contents: "ガイドのページ",
    search: "ガイドを検索",
    none: "この言葉を含むページはありません。",
    results: "この言葉を含むページ",
    language: "ガイドの言語",
  },
};
const plain = (s: string) =>
  s
    .replace(/^\|[\s:|-]+\|?$/gm, "")
    .replace(/\*\*|`|\||^#+ |^(?:[-*]|\d+\.) /gm, "")
    .replace(/\[([^\]]+)\]\(#[a-z]+\)/g, "$1");

/** The text around the first match, for a search result. */
function excerpt(page: GuidePage, term: string) {
  const text = plain(page.body).replace(/\s+/g, " ");
  const at = text.toLowerCase().indexOf(term);
  if (at < 0) return page.description;
  const from = Math.max(0, at - 40);
  return `${from ? "…" : ""}${text.slice(from, at + 100)}…`;
}

export function Guide() {
  const [language, setLanguage] = useHeld<GuideLanguage>(
    "guide-language",
    navigator.language.startsWith("ja") ? "ja" : "en",
  );
  const [slug, setSlug] = useHeld("guide-page", "start");
  const [query, setQuery] = useHeld("guide-query", "");
  const article = useRef<HTMLElement>(null);
  const pages = guide[language];
  const at = Math.max(
    0,
    pages.findIndex((p) => p.slug === slug),
  );
  const page = pages[at];
  const blocks = useMemo(() => parseBlocks(page?.body ?? ""), [page]);
  const t = words[language];
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = terms.length
    ? pages.filter((p) => {
        const text =
          `${p.title} ${p.description} ${plain(p.body)}`.toLowerCase();
        return terms.every((term) => text.includes(term));
      })
    : [];
  const open = (next: string) => {
    setSlug(next);
    setQuery("");
    requestAnimationFrame(() => {
      article.current?.closest(".tile-body")?.scrollTo({ top: 0 });
      article.current?.focus({ preventScroll: true });
    });
  };
  if (!page) return null;
  return (
    <div className="guide" lang={language}>
      <aside className="guide-side">
        <label className="guide-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            aria-label={t.search}
            placeholder={t.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {/* In a narrow tile this replaces the list, which would push the page down. */}
        <select
          className="guide-pick"
          aria-label={t.contents}
          value={page.slug}
          onChange={(e) => open(e.target.value)}
        >
          {pages.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.title}
            </option>
          ))}
        </select>
        <nav aria-label={t.contents}>
          <ol>
            {pages.map((p) => (
              <li key={p.slug}>
                <button
                  type="button"
                  aria-current={
                    p === page && !terms.length ? "page" : undefined
                  }
                  onClick={() => open(p.slug)}
                >
                  {p.title}
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <div className="segmented" role="group" aria-label={t.language}>
          {(["ja", "en"] as const).map((l) => (
            <button
              key={l}
              type="button"
              className={l === language ? "selected" : ""}
              aria-pressed={l === language}
              onClick={() => setLanguage(l)}
            >
              {l === "ja" ? "日本語" : "English"}
            </button>
          ))}
        </div>
      </aside>
      <article ref={article} tabIndex={-1}>
        {terms.length ? (
          <>
            <h1>{t.results}</h1>
            {found.length ? (
              <ul className="guide-results">
                {found.map((p) => (
                  <li key={p.slug}>
                    <button type="button" onClick={() => open(p.slug)}>
                      <strong>{p.title}</strong>
                      <span>{excerpt(p, terms[0])}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t.none}</p>
            )}
          </>
        ) : (
          <>
            <h1>{page.title}</h1>
            <p className="guide-lede">{page.description}</p>
            {page.slug === "tiles" && <SplitFigure language={language} />}
            {blocks.map((b, i) => (
              <BlockView key={i} block={b} open={open} />
            ))}
            <nav className="guide-turn">
              {pages[at - 1] && (
                <button type="button" onClick={() => open(pages[at - 1].slug)}>
                  <ArrowLeft size={16} aria-hidden="true" />
                  {pages[at - 1].title}
                </button>
              )}
              {pages[at + 1] && (
                <button
                  type="button"
                  className="next"
                  onClick={() => open(pages[at + 1].slug)}
                >
                  {pages[at + 1].title}
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              )}
            </nav>
          </>
        )}
      </article>
    </div>
  );
}
