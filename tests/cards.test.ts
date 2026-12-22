import "fake-indexeddb/auto";
import { beforeEach, expect, it, vi } from "vitest";
import {
  deckContext,
  deckProvider,
  generateCards,
  validateCards,
} from "../src/ai/cards";
import { localProvider } from "../src/ai/local-provider";
import { generate, profileKey } from "../src/ai/providers";
import { cardsCsv, parseCardsCsv } from "../src/core/card-csv";
import { db, getSettings, updateSettings } from "../src/core/db";

vi.mock("../src/ai/providers", () => ({
  generate: vi.fn(),
  profileKey: vi.fn(),
}));
const provider = {
  ...localProvider,
  baseUrl: "https://example.org/v1",
  model: "external",
};
const online = { id: "primary", label: "Online", provider };
const local = { ...online, provider: localProvider };
const notes = [
  { id: "first", title: "資料", body: "選択したテキスト一。" },
  {
    id: "second",
    title: "講義",
    course: "文学",
    body: "他人の個性を尊重する。",
  },
];
const card = {
  front: "何を尊重する？",
  back: "他人の個性",
  source: "S2",
  quote: "他人の個性を尊重する",
};
const answer = JSON.stringify({ cards: [card] });
const signal = new AbortController().signal;
beforeEach(async () => {
  vi.resetAllMocks();
  await db.settings.clear();
});

it("preserves the external default when chat returns to local without sending or rewriting chat settings", async () => {
  await updateSettings({ provider: localProvider });
  expect(deckProvider(await getSettings())).toBeUndefined();
  const fallback = { ...online, id: "fallback" };
  await updateSettings({ studyProviders: [fallback] });
  expect(deckProvider(await getSettings())).toEqual(fallback);
  await updateSettings({ provider });
  expect(deckProvider(await getSettings())?.id).toBe("primary");
  await updateSettings({ provider: localProvider });
  const settings = await getSettings();
  expect(deckProvider(settings)?.provider).toEqual(provider);
  expect(settings.provider).toEqual(localProvider);
  await updateSettings({
    provider: { ...provider, baseUrl: "http://localhost:8080" },
  });
  expect(deckProvider(await getSettings())).toEqual(fallback);
  expect(generate).not.toHaveBeenCalled();
});

it.each([online, local])(
  "generates from the exact preview with explicit $provider.model, returning unsaved drafts with source links",
  async (profile) => {
    const options = { count: 2, language: "Japanese" };
    const preview = deckContext(profile, notes, options);
    expect(preview.error).toBe("");
    expect(preview.prompt).toContain("2 distinct flashcards in Japanese");
    expect(preview.prompt).toContain(notes[0].body);
    expect(preview.prompt).toContain(notes[1].body);
    vi.mocked(generate).mockResolvedValueOnce(answer);
    expect(await generateCards(profile, notes, signal, options)).toEqual([
      {
        front: card.front,
        back: card.back,
        course: "文学",
        citation: { noteId: "second", title: "講義", quote: card.quote },
      },
    ]);
    expect(generate).toHaveBeenCalledExactlyOnceWith(
      profile.provider,
      preview.prompt,
      signal,
      preview.instruction,
      undefined,
    );
    expect(await db.cards.count()).toBe(0);
  },
);

it("uses the selected secondary profile and stops on errors without changing providers", async () => {
  const fallback = { ...online, id: "fallback" };
  await expect(generateCards(fallback, notes, signal)).rejects.toThrow(/key/);
  expect(generate).not.toHaveBeenCalled();
  vi.mocked(profileKey).mockReturnValueOnce("mock");
  vi.mocked(generate).mockResolvedValueOnce("no JSON");
  await expect(generateCards(fallback, notes, signal)).rejects.toThrow(/JSON/);
  expect(profileKey).toHaveBeenCalledWith("fallback", provider.baseUrl);
  expect(generate).toHaveBeenCalledExactlyOnceWith(
    provider,
    expect.any(String),
    signal,
    expect.any(String),
    "mock",
  );
});

it("rejects missing, oversized or cancelled input and invalid count before sending", async () => {
  await expect(generateCards(online, [], signal)).rejects.toThrow(/text/);
  await expect(
    generateCards(online, [{ ...notes[0], body: " " }], signal),
  ).rejects.toThrow(/text/);
  await expect(
    generateCards(
      { ...online, provider: { ...provider, contextChars: 3 } },
      notes,
      signal,
    ),
  ).rejects.toThrow(/budget/);
  await expect(
    generateCards(local, notes, AbortSignal.abort()),
  ).rejects.toThrow();
  for (const count of [0, 1.5, 31])
    await expect(
      generateCards(online, notes, signal, { count }),
    ).rejects.toThrow(/30/);
  expect(generate).not.toHaveBeenCalled();
});

it("rejects the entire response for malformed, unsupported, duplicate or excessive cards", () => {
  for (const cards of [
    [],
    [{ ...card, front: " " }],
    [{ ...card, extra: true }],
    [{ ...card, source: "S1" }],
    [{ ...card, source: "S3" }],
    [{ ...card, quote: "invented" }],
    [card, { ...card, front: " " + card.front }],
  ]) {
    expect(() => validateCards({ cards }, notes, 2)).toThrow();
  }
  expect(() =>
    validateCards({ cards: [card, { ...card, front: "Different" }] }, notes, 1),
  ).toThrow();
});

it("round-trips multilingual, quoted and multiline CSV and can read Anki tab exports", () => {
  const draft = {
    front: 'A, "quoted"\nquestion',
    back: "答え",
    course: "講義",
  };
  const csv = cardsCsv(
    [{ ...draft, deckId: "a" }],
    [{ id: "a", name: "Deck", createdAt: 0 }],
  );
  const math = { front: "=X", back: "'literal", course: "-Y" };
  expect(cardsCsv([math])).toContain("'=X");
  expect(parseCardsCsv(cardsCsv([math])).cards).toEqual([math]);
  expect(csv).toContain("#deck column:4");
  expect(csv).toContain('"Deck"');
  expect(parseCardsCsv(csv)).toEqual({ cards: [draft], skipped: 0 });
  expect(parseCardsCsv("#separator:tab\n#tags column:3\nQ\tA\ttag")).toEqual({
    cards: [{ front: "Q", back: "A", course: "" }],
    skipped: 0,
  });
  expect(parseCardsCsv("\ufeffFront,Back\nQ,A\nMissing,\n,B")).toEqual({
    cards: [{ front: "Q", back: "A", course: "" }],
    skipped: 2,
  });
  expect(() => parseCardsCsv('Q,"unterminated')).toThrow(/quoted/);
});

it("reads tab-separated cards whose questions all contain a comma", () => {
  expect(
    parseCardsCsv("Hello, world\tGreeting\nYes, please\tAccepting\n"),
  ).toEqual({
    cards: [
      { front: "Hello, world", back: "Greeting", course: "" },
      { front: "Yes, please", back: "Accepting", course: "" },
    ],
    skipped: 0,
  });
  expect(parseCardsCsv('"a\tb",A\n"c\td",B\n').cards).toEqual([
    { front: "a\tb", back: "A", course: "" },
    { front: "c\td", back: "B", course: "" },
  ]);
});
