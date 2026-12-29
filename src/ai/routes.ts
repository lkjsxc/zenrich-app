// Where each AI feature sends its work, read from the same settings and
// choices the features use, so Settings can answer "where does this run and
// what leaves my computer?" in one line per feature. Nothing here changes a
// route.
import type { Provider, Settings } from "../core/schema";
import { isAutomaticFreeProfile } from "../study/model";
import { studyProfiles } from "../study/connections";
import { cardChoice, cardProfile, deckProvider, type CardWhere } from "./cards";
import { isLocalProvider } from "./local-provider";
import type { LocalStatus } from "./local";
import { DEFAULT_SPEECH } from "./transcription";

export type Route =
  | { kind: "local" }
  /** A server the student runs on this computer (Ollama, LM Studio). */
  | { kind: "loopback"; host: string }
  | { kind: "online"; service: string; model: string }
  | { kind: "off" }
  | { kind: "none" };

export type FeatureRoute = {
  id: "assistant" | "study" | "cards" | "transcripts";
  name: string;
  route: Route;
  /** What one request sends when the route is online; otherwise unused. */
  sends: string;
  /** Why the feature cannot run as set, in one line; empty when it can. */
  issue: string;
  /** A note that is not a problem (a download that happens on first use). */
  note: string;
  /** Where in Settings the student changes this route. */
  fix: "ai" | "speech";
};

export type RouteInput = {
  settings: Settings;
  /** AI on this computer exists here (the desktop app or Edge). */
  localAi: boolean;
  /** The bundled speech helper exists here (the desktop app or Edge helper). */
  localSpeech: boolean;
  /** The local engine's last state; undefined while the first check runs. */
  local?: LocalStatus["state"];
  /** The choice Make cards remembers (it applies only to an online Settings choice). */
  cardWhere?: CardWhere;
  /** The local speech models last checked out (a hint). */
  speechReady: boolean;
};

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const SERVICES: Record<string, string> = {
  "openrouter.ai": "OpenRouter",
  "generativelanguage.googleapis.com": "Google Gemini",
  "api.openai.com": "OpenAI",
  "api.anthropic.com": "Anthropic",
  "api.groq.com": "Groq",
  "api.mistral.ai": "Mistral",
};

/** The route of one connection, named the way the student knows it. */
export function providerRoute(provider: Provider): Route {
  if (isLocalProvider(provider)) return { kind: "local" };
  let url: URL;
  try {
    url = new URL(provider.baseUrl);
  } catch {
    return { kind: "none" };
  }
  if (LOOPBACK.includes(url.hostname))
    return { kind: "loopback", host: url.host };
  if (!provider.model.trim()) return { kind: "none" };
  return {
    kind: "online",
    service: SERVICES[url.hostname] ?? url.hostname,
    model: provider.model,
  };
}

function localIssue(native: boolean, state?: LocalStatus["state"]) {
  if (!native) return "AI on this computer needs the desktop app.";
  if (state === "unsupported")
    return "AI on this computer is not available here.";
  if (state === "downloading" || state === "verifying")
    return "Waiting for the study model download.";
  if (state === "missing")
    return "The study model is not downloaded yet (5.1 GB).";
  return "";
}

function issueFor(route: Route, input: RouteInput) {
  if (route.kind === "local") return localIssue(input.localAi, input.local);
  if (route.kind === "none") return "No connection is set up.";
  return "";
}

export function featureRoutes(input: RouteInput): FeatureRoute[] {
  const { settings } = input;
  const primary = providerRoute(settings.provider);

  const study = studyProfiles(settings);
  const studyOff = settings.studyQuizzes === false;
  const studyRoute: Route = studyOff
    ? { kind: "off" }
    : providerRoute(study[0].provider);
  const fallbacks = study
    .slice(1)
    .map((p) => providerRoute(p.provider))
    .filter((r) => r.kind === "online")
    .map((r) => r.service);
  const notFree = study.find((p) => !isAutomaticFreeProfile(p));

  const cardChosen = cardChoice(settings, input.cardWhere);
  const card = cardProfile(settings, cardChosen, input.localAi);
  const cardRoute: Route = card
    ? providerRoute(card.provider)
    : cardChosen === "local"
      ? { kind: "local" }
      : { kind: "none" };
  // The online service Make cards also offers for one run, if any.
  const cardOnline = deckProvider(settings);
  const cardOther =
    cardRoute.kind === "local" && cardOnline
      ? providerRoute(cardOnline.provider)
      : undefined;

  // As Transcripts and Settings read it; the bundled helper is the loopback
  // default, so on the desktop app that is this computer.
  const speech = settings.speech ?? DEFAULT_SPEECH;
  const speechRoute: Route =
    input.localSpeech && LOOPBACK.includes(hostOf(speech.baseUrl))
      ? { kind: "local" }
      : providerRoute({ ...noProvider, ...speech });

  return [
    {
      id: "assistant",
      name: "AI assistant and summaries",
      route: primary,
      sends: "Your question and the pages you choose",
      issue: issueFor(primary, input),
      note: "",
      fix: "ai",
    },
    {
      id: "study",
      name: "Study quiz answers",
      route: studyRoute,
      sends: "Each quiz with its pictures, and the lecture before it",
      issue: studyOff
        ? ""
        : studyRoute.kind !== "none" && notFree
          ? "Study answers only with AI on this computer or a free connection, so it guesses each quiz without reading the lecture."
          : issueFor(studyRoute, input),
      note: studyOff
        ? "Turned off in Study: runs stop before each quiz."
        : fallbacks.length
          ? `Then ${fallbacks.join(", ")} if that is busy.`
          : "",
      fix: "ai",
    },
    {
      id: "cards",
      name: "Making cards",
      route: cardRoute,
      sends: "The pages you make cards from",
      issue:
        cardRoute.kind === "none"
          ? "Add an online service below, or choose This computer when making cards."
          : issueFor(cardRoute, input),
      // Make cards can pick the other route for a run, so say so here.
      note:
        cardRoute.kind === "online" && input.localAi
          ? "Make cards also offers This computer."
          : cardOther?.kind !== "online"
            ? ""
            : primary.kind === "local"
              ? `Make cards sends pages to ${cardOther.service} only when you choose it there for that visit.`
              : `Chosen on Make cards, which also offers ${cardOther.service}.`,
      fix: "ai",
    },
    {
      id: "transcripts",
      name: "Lecture transcripts",
      route: speechRoute,
      sends: "Lecture audio",
      issue: speechRoute.kind === "none" ? "No speech service is set up." : "",
      // Course collection and Study call the bundled helper directly and never
      // read this connection; only imported recordings follow it.
      note:
        speechRoute.kind === "local"
          ? input.speechReady
            ? ""
            : "The speech model downloads on the first transcript (about 940 MB)."
          : input.localSpeech
            ? "For imported recordings. Course collection and Study transcribe on this computer."
            : "",
      fix: "speech",
    },
  ];
}

const noProvider: Provider = {
  protocol: "openai",
  baseUrl: "",
  model: "",
  maxTokens: 0,
  contextChars: 0,
  instruction: "",
};
function hostOf(base: string) {
  try {
    return new URL(base).hostname;
  } catch {
    return "";
  }
}

/** What the "Runs on" cell says. */
export function routeLabel(route: Route) {
  switch (route.kind) {
    case "local":
      return "This computer";
    case "loopback":
      return `A server on this computer (${route.host})`;
    case "online":
      return `${route.service} · ${route.model}`;
    case "off":
      return "Off";
    case "none":
      return "Not set up";
  }
}

/** What leaves the computer for one feature as set. */
export function sentOnline(row: FeatureRoute) {
  return row.route.kind === "online" ? row.sends : "Nothing";
}

const lower = (name: string) =>
  name.startsWith("AI") || name.startsWith("Study")
    ? name
    : name[0].toLowerCase() + name.slice(1);
function list(names: string[]) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Where things run: features named per online service, then
 * how many features can run as set when any cannot. "Everything" and
 * "everything else" only when true of every feature that is not off.
 */
export function routeSummary(rows: FeatureRoute[]) {
  const services = new Map<string, string[]>();
  for (const row of rows)
    if (row.route.kind === "online")
      services.set(row.route.service, [
        ...(services.get(row.route.service) ?? []),
        row.name,
      ]);
  const rest = rows.filter(
    (r) => r.route.kind !== "online" && r.route.kind !== "off",
  );
  const allLocal =
    rest.length > 0 &&
    rest.every((r) => r.route.kind === "local" || r.route.kind === "loopback");
  const where = !services.size
    ? allLocal
      ? "Everything runs on this computer. Nothing is sent online."
      : "Nothing is sent online."
    : `${[...services]
        .map(([service, names], i) => {
          const text = list(
            names.map((n, j) => (i === 0 && j === 0 ? n : lower(n))),
          );
          // "Making cards" is one activity; the other names are plural.
          const verb =
            names.length === 1 && names[0] === "Making cards" ? "uses" : "use";
          return `${text} ${verb} ${service}`;
        })
        .join("; ")}. ${
        allLocal
          ? "Everything else runs on this computer."
          : "Nothing else is sent online."
      }`;
  const on = rows.filter((r) => r.route.kind !== "off");
  const ready = on.filter((r) => !r.issue).length;
  return ready < on.length
    ? `${where} ${ready} of ${on.length} features ${ready === 1 ? "is" : "are"} ready to use.`
    : where;
}
