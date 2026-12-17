import { CircleCheck, Globe, KeyRound, MonitorCog } from "lucide-react";
import { browserAction } from "../core/desktop-browser";
import { siteOf, STUDY_HOME } from "../core/browser-tabs";
import { useApp } from "./context";
import { openUniversity, useUniversityBrowser } from "./browser-state";

/**
 * What a student needs before in-app collection: a ZEN Study tab, signed in.
 * Zenrich cannot read the page, so it reports only whether a Study tab is open
 * and whether a tab is showing a sign-in page; it does not claim to know who
 * is signed in.
 */
export function CollectionPrerequisite() {
  const { tabs } = useUniversityBrowser();
  const { go } = useApp();
  const pages = tabs.filter((t) => t.kind === "tab");
  const study = pages.find((t) => siteOf(t.address) === "study");
  const signingIn = pages.find(
    (t) => siteOf(t.address) === "sign-in" || t.status === "Sign-in page",
  );
  const state = signingIn
    ? {
        title: "Finish signing in",
        text: "A university tab is showing a sign-in page. Sign in there, then return here.",
        action: "Show sign-in page",
      }
    : !study
      ? {
          title: "Open ZEN Study and sign in",
          text: "Collection reads your completed materials through the same browser you use for ZEN Study, so you need to be signed in there first.",
          action: "Open ZEN Study",
        }
      : {
          title: "ZEN Study is open",
          text: "Zenrich cannot see whether you are signed in. If a course cannot be read, sign in again on the ZEN Study tab and retry.",
          action: "Show ZEN Study",
        };
  const target = signingIn ?? study;
  return (
    <section className="panel collect-gate" aria-label="Before you collect">
      <div className="collect-gate-icon" aria-hidden="true">
        {study && !signingIn ? (
          <CircleCheck size={20} />
        ) : (
          <KeyRound size={20} />
        )}
      </div>
      <div className="collect-gate-body">
        <h2>{state.title}</h2>
        <p>{state.text}</p>
        <p className="small muted">
          Keep Zenrich open while collecting. You can use other sections and
          tabs meanwhile.
        </p>
      </div>
      <button
        type="button"
        className={"button " + (study && !signingIn ? "secondary" : "primary")}
        onClick={() =>
          void (
            target
              ? browserAction(target.label, "activate")
              : openUniversity(STUDY_HOME)
          )
            .then(() => go("browser"))
            .catch(() => {})
        }
      >
        <Globe size={16} />
        {state.action}
      </button>
    </section>
  );
}

/**
 * Shown only when this desktop build cannot collect in-app (the native check
 * failed). Linux, macOS and Windows builds normally collect inside Zenrich.
 */
export function EdgeCollectionFallback({
  hasCollections,
}: {
  hasCollections: boolean;
}) {
  return (
    <section className="panel collect-gate" aria-label="Collect in Edge">
      <div className="collect-gate-icon" aria-hidden="true">
        <MonitorCog size={20} />
      </div>
      <div className="collect-gate-body">
        <h2>Collect courses in Edge on this computer</h2>
        <p>
          This copy of Zenrich cannot collect courses itself. Update Zenrich to
          collect here, or collect with the Zenrich extension in Microsoft Edge.
          You can still browse ZEN Study and Portal in Zenrich.
        </p>
        <p className="small muted">
          {hasCollections
            ? "Your saved collections below are unaffected. To add more, collect in Edge, then import the collection here."
            : "Set up Edge collection once, collect in Edge, then use Import collection to read the result here."}
        </p>
      </div>
      <a className="button secondary" href="#/settings">
        Set up Edge collection
      </a>
    </section>
  );
}
