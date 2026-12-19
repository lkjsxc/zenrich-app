// Synthetic settings only: no keys, no requests, no learning data.
import { describe, expect, it } from "vitest";
import {
  defaultSettings,
  type Provider,
  type Settings,
} from "../src/core/schema";
import { localProvider } from "../src/ai/local-provider";
import { cardWhere } from "../src/ai/cards";
import {
  featureRoutes,
  routeLabel,
  routeSummary,
  sentOnline,
  type RouteInput,
} from "../src/ai/routes";

const online = (over: Partial<Provider> = {}): Provider => ({
  protocol: "openai",
  baseUrl: "https://example.org/v1",
  model: "study-model",
  maxTokens: 1200,
  contextChars: 16000,
  instruction: "",
  ...over,
});
const freeRouter = online({
  baseUrl: "https://openrouter.ai/api/v1",
  model: "vendor/model:free",
  freeOnly: true,
});
const desktop = (settings: Partial<Settings>, over: Partial<RouteInput> = {}) =>
  featureRoutes({
    settings: { ...defaultSettings, provider: localProvider, ...settings },
    localAi: true,
    localSpeech: true,
    local: "ready",
    speechReady: true,
    ...over,
  });
const byId = (rows: ReturnType<typeof featureRoutes>) =>
  Object.fromEntries(rows.map((r) => [r.id, r]));

describe("where each AI feature runs", () => {
  it("says nothing leaves on a fresh desktop profile with the models ready", () => {
    const rows = desktop({});
    expect(rows.map((r) => routeLabel(r.route))).toEqual([
      "This computer",
      "This computer",
      // No online service and This computer not chosen on Make cards.
      "Not set up",
      "This computer",
    ]);
    expect(rows.map(sentOnline)).toEqual(Array(4).fill("Nothing"));
    expect(byId(rows).cards.issue).toBe(
      "Add an online service below, or choose This computer when making cards.",
    );
    expect(routeSummary(rows)).toBe(
      "Nothing is sent online. 3 of 4 features are ready to use.",
    );
    expect(routeSummary(desktop({}, { cardWhere: "local" }))).toBe(
      "Everything runs on this computer. Nothing is sent online.",
    );
  });

  it("shows that Make cards still uses the online service kept from before choosing this computer", () => {
    const rows = desktop({ lastOnlineProvider: freeRouter });
    const cards = byId(rows).cards;
    expect(routeLabel(cards.route)).toBe("OpenRouter · vendor/model:free");
    expect(sentOnline(cards)).toBe("The pages you make cards from");
    expect(cards.note).toBe(
      "Chosen on Make cards, where This computer is also offered.",
    );
    expect(routeSummary(rows)).toBe(
      "Making cards uses OpenRouter. Everything else runs on this computer.",
    );
    // The same choice Make cards reads: This computer when chosen there.
    const chosen = desktop(
      { lastOnlineProvider: freeRouter },
      { cardWhere: "local" },
    );
    expect(routeLabel(byId(chosen).cards.route)).toBe("This computer");
  });

  it("names the service and stops Study at quizzes on a paid connection", () => {
    const rows = desktop({ provider: online() });
    const { assistant, study, cards } = byId(rows);
    expect(routeLabel(assistant.route)).toBe("example.org · study-model");
    expect(sentOnline(assistant)).toBe(
      "Your question and the pages you choose",
    );
    expect(study.issue).toBe(
      "Study answers only with AI on this computer or a free connection, so runs stop at each quiz.",
    );
    expect(routeLabel(cards.route)).toBe("example.org · study-model");
    expect(routeSummary(rows)).toBe(
      "AI assistant and summaries, Study quiz answers and making cards use example.org. Everything else runs on this computer. 3 of 4 features are ready to use.",
    );
  });

  it("lists the free fallback and reports Study as off when quizzes are off", () => {
    const fallback = {
      id: "gemini-free",
      label: "Gemini free fallback",
      provider: online({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        model: "gemini-3.8-flash",
      }),
      freeTier: { project: "my-free-project", verifiedAt: 1 },
    };
    const rows = desktop({ provider: freeRouter, studyProviders: [fallback] });
    expect(byId(rows).study.issue).toBe("");
    expect(byId(rows).study.note).toBe("Then Google Gemini if that is busy.");
    const off = byId(
      desktop({ provider: freeRouter, studyQuizzes: false }),
    ).study;
    expect(routeLabel(off.route)).toBe("Off");
    expect(sentOnline(off)).toBe("Nothing");
    expect(off.note).toBe("Turned off in Study: runs stop before each quiz.");
  });

  it("explains a local model that is not downloaded and a first-use speech download", () => {
    const rows = byId(desktop({}, { local: "missing", speechReady: false }));
    expect(rows.assistant.issue).toBe(
      "The study model is not downloaded yet (5.1 GB).",
    );
    expect(rows.study.issue).toBe(rows.assistant.issue);
    expect(rows.transcripts.issue).toBe("");
    expect(routeSummary(Object.values(rows))).toBe(
      "Nothing is sent online. 1 of 4 features is ready to use.",
    );
    expect(rows.transcripts.note).toBe(
      "The speech model downloads on the first transcript (about 940 MB).",
    );
  });

  it("says lecture audio leaves for a remote speech service, and loopback servers stay local", () => {
    const rows = desktop({
      provider: online({ baseUrl: "http://localhost:11434/v1" }),
      speech: { baseUrl: "https://api.openai.com/v1", model: "whisper-x" },
    });
    const { assistant, transcripts } = byId(rows);
    expect(routeLabel(assistant.route)).toBe(
      "A server on this computer (localhost:11434)",
    );
    expect(sentOnline(assistant)).toBe("Nothing");
    expect(routeLabel(transcripts.route)).toBe("OpenAI · whisper-x");
    expect(sentOnline(transcripts)).toBe("Lecture audio");
  });

  it("groups features by service in the sentence", () => {
    const rows = desktop({
      provider: freeRouter,
      speech: { baseUrl: "https://api.openai.com/v1", model: "whisper-x" },
    });
    expect(routeSummary(rows)).toBe(
      "AI assistant and summaries, Study quiz answers and making cards use OpenRouter; lecture transcripts use OpenAI. Nothing else is sent online.",
    );
  });
});

describe("Make cards route choice", () => {
  it("defaults to online and uses this computer only when chosen and available", () => {
    expect(cardWhere(undefined, true, true)).toBe("online");
    expect(cardWhere("local", true, true)).toBe("local");
    expect(cardWhere("local", true, false)).toBeUndefined();
    expect(cardWhere("online", false, true)).toBeUndefined();
  });
});
