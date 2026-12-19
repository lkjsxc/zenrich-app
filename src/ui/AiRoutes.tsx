// Settings > AI and transcription, first part: one sentence on where things
// run, then one line per feature with what it sends online. It only reads;
// the controls below it change the routes (status before settings).
import { CircleAlert, CircleOff, Cloud, Cpu } from "lucide-react";
import { localSupported } from "../ai/local-provider";
import { useLocalAi } from "../ai/useLocalAi";
import {
  featureRoutes,
  routeLabel,
  routeSummary,
  sentOnline,
  type FeatureRoute,
} from "../ai/routes";
import { hasNativeArchive } from "../archive/native";
import { isDesktop } from "../core/desktop-browser";
import { useSpeechReadyAt } from "./AiSetup";
import { useApp } from "./context";
import { loadCardChoice } from "./review/Generate";

/** Element ids in Settings that each row's Set up scrolls to. */
export const ROUTE_TARGETS = { ai: "ai-where", speech: "ai-speech" } as const;

function RouteIcon({ row }: { row: FeatureRoute }) {
  const Icon =
    row.route.kind === "online"
      ? Cloud
      : row.route.kind === "local" || row.route.kind === "loopback"
        ? Cpu
        : CircleOff;
  return <Icon size={16} aria-hidden="true" />;
}

export function AiRoutes() {
  const { settings } = useApp();
  const localAi = localSupported();
  const ai = useLocalAi(localAi);
  const speechReady = useSpeechReadyAt() > 0;
  const rows = featureRoutes({
    settings,
    localAi,
    localSpeech: isDesktop() || hasNativeArchive(),
    local: ai.status?.state,
    cardWhere: loadCardChoice().where,
    speechReady,
  });
  const show = (row: FeatureRoute) => {
    const target = document.getElementById(ROUTE_TARGETS[row.fix]);
    target?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    target
      ?.querySelector<HTMLElement>(
        "input:not(:disabled), button:not(:disabled)",
      )
      ?.focus({
        preventScroll: true,
      });
  };
  return (
    <div className="ai-routes">
      <h3 id="ai-routes-title">Where each feature runs</h3>
      <p className="ai-routes-summary">{routeSummary(rows)}</p>
      <ul className="ai-routes-list" aria-labelledby="ai-routes-title">
        {rows.map((row) => (
          <li key={row.id} data-route={row.route.kind}>
            <span className="ai-route-name">{row.name}</span>
            <span className="ai-route-where">
              <RouteIcon row={row} />
              {routeLabel(row.route)}
            </span>
            <span className="ai-route-sent">
              Sent online: {sentOnline(row)}
            </span>
            {row.issue && (
              <span className="ai-route-issue">
                <CircleAlert size={14} aria-hidden="true" />
                {row.issue}{" "}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => show(row)}
                >
                  Set up
                </button>
              </span>
            )}
            {row.note && <span className="ai-route-note">{row.note}</span>}
          </li>
        ))}
      </ul>
      <p className="muted small">
        Nothing is sent or downloaded until you use a feature or choose a
        download below.
      </p>
    </div>
  );
}
