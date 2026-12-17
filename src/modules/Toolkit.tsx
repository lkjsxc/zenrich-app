import { Download, Puzzle } from "lucide-react";
import { useApp, type Route } from "../ui/context";
import { modules } from "./registry";
import { updateSettings } from "../core/db";
import { PageTitle, ExternalLink } from "../ui/shared";
import { download } from "../core/portable";
export function Toolkit() {
  const { settings, run, go } = useApp();
  const isExtension = location.protocol === "chrome-extension:";
  const getCompanion = (name: string) =>
    run(async () => {
      const response = await fetch(`./companion/${name}`);
      if (!response.ok)
        throw new Error("Build the project before downloading the companion.");
      await download(name, await response.blob());
    });
  async function toggle(id: string) {
    const enabled = settings.modules.includes(id);
    let next = enabled
      ? settings.modules.filter((x) => x !== id)
      : [...settings.modules, id];
    if (id === "library" && enabled)
      next = next.filter((x) => !["assistant", "lectures"].includes(x));
    if (
      !enabled &&
      ["assistant", "lectures"].includes(id) &&
      !next.includes("library")
    )
      next.push("library");
    await run(
      () => updateSettings({ modules: next }),
      enabled ? "Tool hidden. Your saved data is kept." : "Tool enabled.",
    );
  }
  return (
    <>
      <PageTitle
        title="Customize tools"
        description="Choose which tools appear in your workspace. Hiding a tool keeps its data."
      />
      <section className="panel tool-list" aria-label="Tools">
        {modules.map((m) => {
          const on = settings.modules.includes(m.id);
          return (
            <div className="tool-row" key={m.id}>
              <span className="tool-icon">
                <m.icon size={22} />
              </span>
              <div className="tool-text">
                <h2>{m.title}</h2>
                <p>{m.description}</p>
              </div>
              {on && (
                <button
                  className="text-link"
                  aria-label={`Open ${m.title}`}
                  onClick={() => go(m.id as Route)}
                >
                  Open
                </button>
              )}
              <label className="tool-switch">
                <span>{on ? "On" : "Off"}</span>
                <button
                  className={"toggle " + (on ? "on" : "")}
                  role="switch"
                  aria-checked={on}
                  aria-label={`Show ${m.title}`}
                  onClick={() => toggle(m.id)}
                >
                  <span />
                </button>
              </label>
            </div>
          );
        })}
      </section>
      <section className="panel companion-section">
        <div className="tool-icon">
          <Puzzle size={28} />
        </div>
        <div>
          <h2>ZEN Study & Portal companion</h2>
          <p>Save passages and page links from ZEN Study and Portal. The extension saves them directly; the userscript downloads a file to import.</p>
          <div className="button-row">
            <button
              className="button secondary"
              onClick={() => getCompanion("zenrich.user.js")}
            >
              <Download size={16} />
              Userscript
            </button>
            {!isExtension && (
              <button
                className="button secondary"
                onClick={() => getCompanion("zenrich-extension.zip")}
              >
                <Download size={16} />
                Edge extension
              </button>
            )}
            <ExternalLink href="https://github.com/lkjsxc/zenrich-app">
              Source & installation
            </ExternalLink>
          </div>
          <p className="footnote">
            The extension runs only on www.nnn.ed.nico, nnn.ed.nico, and
            portal.zen.ac.jp. A userscript manager is optional; use the
            extension instead if you prefer. Mobile browsers without extension
            support can use the workspace and manual imports.
          </p>
        </div>
      </section>
    </>
  );
}
