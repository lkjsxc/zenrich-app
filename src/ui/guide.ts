// The guide's text: docs/guide/<language>.md holds every page of a language,
// each beginning with "=== slug | title | description".
import en from "../../docs/guide/en.md?raw";
import ja from "../../docs/guide/ja.md?raw";

export type GuidePage = {
  slug: string;
  title: string;
  description: string;
  body: string;
};
export type GuideLanguage = "en" | "ja";

export function parseGuide(source: string): GuidePage[] {
  return source
    .split(/^=== /m)
    .slice(1)
    .map((part) => {
      const end = part.indexOf("\n");
      const [slug, title, description] = part
        .slice(0, end)
        .split("|")
        .map((s) => s.trim());
      return { slug, title, description, body: part.slice(end + 1).trim() };
    });
}

export const guide: Record<GuideLanguage, GuidePage[]> = {
  en: parseGuide(en),
  ja: parseGuide(ja),
};

export type Block =
  | { kind: "h2" | "h3"; text: string; id: string }
  | { kind: "p"; text: string }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "table"; head: string[]; rows: string[][] };

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

/** The Markdown the guide uses: headings, paragraphs, lists and tables. */
export function parseBlocks(body: string): Block[] {
  const blocks: Block[] = [];
  let heading = 0;
  for (const chunk of body.split(/\n\s*\n|\n(?=#{2,3} )/)) {
    const lines = chunk.split("\n").filter((l) => l.trim());
    if (!lines.length) continue;
    const h = /^(#{2,3}) (.*)$/.exec(lines[0]);
    if (h) {
      blocks.push({
        kind: h[1].length === 2 ? "h2" : "h3",
        text: h[2],
        id: `guide-${++heading}`,
      });
      lines.shift();
    }
    // A paragraph can lead straight into its list or table.
    let run: string[] = [];
    const paragraph = () => {
      if (run.length) blocks.push({ kind: "p", text: run.join(" ") });
      run = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const item = /^(?:([-*])|\d+\.) (.*)$/.exec(line);
      const last = blocks.at(-1);
      if (item) {
        paragraph();
        const kind = item[1] ? "ul" : "ol";
        const list = blocks.at(-1);
        if (i && list?.kind === kind) list.items.push(item[2]);
        else blocks.push({ kind, items: [item[2]] });
      } else if (line.startsWith("|") && /^\|[\s:|-]+\|?$/.test(lines[i + 1])) {
        paragraph();
        const table = { kind: "table" as const, head: cells(line), rows: [] };
        const rows: string[][] = table.rows;
        for (i += 2; i < lines.length && lines[i].startsWith("|"); i++)
          rows.push(cells(lines[i]));
        i--;
        blocks.push(table);
      } else if (
        /^\s+\S/.test(line) &&
        !run.length &&
        (last?.kind === "ul" || last?.kind === "ol")
      )
        last.items[last.items.length - 1] += ` ${line.trim()}`;
      else run.push(line.trim());
    }
    paragraph();
  }
  return blocks;
}
