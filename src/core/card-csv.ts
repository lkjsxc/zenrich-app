import Papa from "papaparse";
import { cardDraftSchema, maxCards, type CardDraft, type Deck } from "./schema";

// Prefix spreadsheet formulas and literal leading apostrophes. Mark our own
// exports so importing them can recover both without changing third-party CSV.
const escapePrefix = /^[=+@'\t\r-]/;
const marker = "#zenrich:escaped";

/** Anki text import headers keep field names out of the first card. */
export function cardsCsv(
  cards: readonly (CardDraft & { deckId?: string })[],
  decks?: readonly Deck[],
) {
  const names = new Map(decks?.map((d) => [d.id, d.name]));
  const header =
    "#separator:comma\r\n#html:false\r\n#columns:Front,Back,Course" +
    (decks ? ",Deck\r\n#deck column:4" : "");
  const rows = cards.map((card) => {
    const row = [card.front, card.back, card.course ?? ""];
    if (decks) row.push(names.get(card.deckId ?? "") ?? "");
    return row;
  });
  return (
    header +
    "\r\n" +
    marker +
    "\r\n" +
    Papa.unparse(rows, { quotes: true, escapeFormulae: escapePrefix })
  );
}

/** Scheduling and citations belong to workspace backups. The caller selects the destination deck. */
export function parseCardsCsv(text: string) {
  if (text.length > 50_000_000) throw new Error("Card file is too large.");
  let input = text.replace(/^\uFEFF/, "");
  const headers = new Map<string, string>();
  for (;;) {
    const match = /^#([\w ]+):([^\r\n]*)(?:\r\n?|\n|$)/.exec(input);
    if (!match) break;
    headers.set(match[1].toLowerCase(), match[2].trim());
    input = input.slice(match[0].length);
  }
  const separator = headers.get("separator")?.toLowerCase();
  const delimiters = new Map([
    ["comma", ","],
    ["tab", "\t"],
    ["semicolon", ";"],
  ]);
  // Papa prefers the first delimiter on a tie, so a comma in every question
  // would split a tab-separated file. Tabs in every row settle it first.
  const tabbed = Papa.parse<string[]>(input, {
    delimiter: "\t",
    skipEmptyLines: "greedy",
    preview: 10,
  });
  const guess =
    !tabbed.errors.length && tabbed.data.every((row) => row.length > 1)
      ? "\t"
      : "";
  const { data, errors, meta } = Papa.parse<string[]>(input, {
    delimiter: separator ? (delimiters.get(separator) ?? separator) : guess,
    delimitersToGuess: [",", "\t", ";"],
    skipEmptyLines: "greedy",
    preview: maxCards + 2,
  });
  if (errors.some((error) => error.type === "Quotes"))
    throw new Error("Malformed quoted field in card file.");
  if (
    !headers.has("columns") &&
    data[0]?.[0]?.trim().toLowerCase() === "front" &&
    data[0][1]?.trim().toLowerCase() === "back"
  )
    data.shift();
  if (meta.truncated || data.length > maxCards)
    throw new Error("Too many cards in one file.");
  const cards: CardDraft[] = [];
  let skipped = 0;
  const special = new Set(
    ["deck", "tags", "notetype", "guid"].map(
      (k) => Number(headers.get(k + " column")) - 1,
    ),
  );
  for (const row of data) {
    const fields = row.filter((_, index) => !special.has(index));
    const [front, back, course] =
      headers.get("zenrich") === "escaped"
        ? fields.map((field) =>
            field.startsWith("'") && escapePrefix.test(field.slice(1))
              ? field.slice(1)
              : field,
          )
        : fields;
    const draft = cardDraftSchema.safeParse({
      front,
      back,
      course: course ?? "",
    });
    if (draft.success) cards.push(draft.data);
    else skipped++;
  }
  return { cards, skipped };
}
