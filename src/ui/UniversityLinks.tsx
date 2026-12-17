import { ArrowUpRight, GraduationCap, Landmark } from "lucide-react";
import { isDesktop } from "../core/desktop-browser";
import { PORTAL_HOME, siteOf, STUDY_HOME } from "../core/browser-tabs";
import { useApp } from "./context";
import { openUniversity, useUniversityBrowser } from "./browser-state";
import { focusedView, useTiles } from "./tiles-state";
import { pageLabel } from "../core/tiles";

const links = [
  {
    key: "study",
    name: "ZEN Study",
    href: STUDY_HOME,
    Icon: GraduationCap,
  },
  {
    key: "portal",
    name: "ZEN Portal",
    href: PORTAL_HOME,
    Icon: Landmark,
  },
] as const;

/**
 * The university sites in the sidebar. On desktop they open the site's tab
 * in Zenrich (an open tab is shown, not reloaded). Elsewhere they are
 * ordinary external links and say so.
 */
export function UniversityLinks({ rail = false }: { rail?: boolean }) {
  const desktop = isDesktop();
  const { tabs } = useUniversityBrowser();
  const { notify } = useApp();
  useTiles();
  // The site of the page in the focused tile is "where you are", like a
  // workspace place.
  const label = desktop ? pageLabel(focusedView()) : null;
  const shown = tabs.find((t) => t.kind === "tab" && t.label === label);
  return (
    <nav className="nav-group" aria-label="University sites">
      <p className="nav-heading" aria-hidden="true">
        University
      </p>
      {links.map(({ key, name, href, Icon }) => {
        const open =
          desktop &&
          tabs.some((t) => t.kind === "tab" && siteOf(t.address) === key);
        const here = !!shown && siteOf(shown.address) === key;
        const title = desktop
          ? open
            ? `Show the ${name} tab`
            : `Open ${name} in Zenrich`
          : `${name} (opens in your browser)`;
        return (
          <a
            key={key}
            className={
              "nav-item university-link" +
              (open ? " open" : "") +
              (here ? " active" : "")
            }
            aria-current={here ? "page" : undefined}
            href={href}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (!desktop) return;
              e.preventDefault();
              e.stopPropagation();
              void openUniversity(href).catch(() =>
                notify(`${name} could not be opened. Try again.`),
              );
            }}
            title={rail ? `${name} — ${title}` : title}
          >
            <Icon size={19} aria-hidden="true" />
            <span className="nav-label">{name}</span>
            {desktop ? (
              open && <span className="open-dot" role="img" aria-label="open" />
            ) : (
              <ArrowUpRight
                className="nav-trail"
                size={14}
                aria-hidden="true"
              />
            )}
          </a>
        );
      })}
    </nav>
  );
}
