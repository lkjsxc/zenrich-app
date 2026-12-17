import { useApp, type Route } from "../ui/context";
import { modules } from "./registry";
import { updateSettings } from "../core/db";
import { PageTitle } from "../ui/shared";
export function Toolkit() {
  const { settings, run, go } = useApp();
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
    </>
  );
}
