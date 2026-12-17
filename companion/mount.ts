import { STUDY_VERSION } from "../src/study/model";

/** A newer extension owns the panel; legacy/userscript mounts cannot hide it. */
export function claimCompanion(doc: Document, extension: boolean) {
  const old = doc.getElementById("zenrich-companion");
  if (old) {
    const owner = old.dataset.zenrichOwner;
    if (
      owner === "extension" &&
      (!extension || old.dataset.zenrichVersion === STUDY_VERSION)
    )
      return null;
    if (!extension && owner) return null;
    // Only replace a recognizable Zenrich panel, never an unrelated page node.
    if (
      !old.shadowRoot?.querySelector('.panel[aria-label="Zenrich companion"]')
    )
      return null;
    old.remove();
  }
  const host = doc.createElement("div");
  host.id = "zenrich-companion";
  host.dataset.zenrichOwner = extension ? "extension" : "userscript";
  host.dataset.zenrichVersion = STUDY_VERSION;
  return host;
}
