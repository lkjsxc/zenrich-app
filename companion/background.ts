import { captureSchema } from "../src/core/schema";
import { db, newNote } from "../src/core/db";
import { withWorkspaceImport } from "../src/core/workspace-import";
import { installStudyBroker } from "./study-broker";
import {
  ensureStudyRuntime,
  closeStudyRuntime,
  protectStudyTab,
  releaseStudyTab,
  installNativeRelay,
} from "./study-host";
installStudyBroker({
  protect: protectStudyTab,
  release: releaseStudyTab,
  close: closeStudyRuntime,
});
installNativeRelay();
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!["zenrich.capture", "zenrich.open-workspace"].includes(message?.type))
    return;
  let url: URL;
  try {
    url = new URL(sender.url ?? "");
  } catch {
    return;
  }
  if (
    sender.id !== chrome.runtime.id ||
    url.protocol !== "https:" ||
    !["www.nnn.ed.nico", "nnn.ed.nico", "portal.zen.ac.jp"].includes(
      url.hostname,
    )
  )
    return;
  if (message.type === "zenrich.open-workspace") {
    // Open from the extension rather than a web-page link, which Chromium
    // correctly blocks for private (non-web-accessible) extension resources.
    void chrome.tabs
      .create({ url: chrome.runtime.getURL("workspace/index.html#/study") })
      .then(() => reply({ ok: true }))
      .catch(() => reply({ ok: false }));
    return true;
  }
  const parsed = captureSchema.safeParse(message.capture);
  if (!parsed.success) {
    reply({ ok: false, error: "Invalid capture." });
    return;
  }
  const c = parsed.data;
  try {
    const source = new URL(c.url);
    if (source.origin !== url.origin || source.username || source.password)
      throw new Error("Source mismatch");
  } catch {
    reply({ ok: false, error: "Capture source does not match this page." });
    return;
  }
  void withWorkspaceImport(() =>
    db.transaction("rw", [db.notes, db.tasks], async () => {
      await db.notes.add(
        newNote({
          title: c.title,
          body:
            c.text +
            (c.mediaTime === undefined
              ? ""
              : `\n\nPlayback position: ${c.mediaTime.toFixed(1)} seconds`),
          sourceUrl: c.url,
          kind: "capture",
        }),
      );
      if (c.deadline)
        await db.tasks.add({
          id: crypto.randomUUID(),
          title: c.title,
          course: c.site === "portal" ? "ZEN Portal" : "ZEN Study",
          due: c.deadline,
          done: false,
          createdAt: Date.now(),
        });
    }),
  )
    .then(() => reply({ ok: true }))
    .catch(() =>
      reply({ ok: false, error: "Local storage could not save the capture." }),
    );
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (
    message?.type !== "zenrich.prepare-study" ||
    sender.id !== chrome.runtime.id
  )
    return;
  try {
    if (!/^https:\/\/(www\.)?nnn\.ed\.nico\//.test(sender.url ?? "")) return;
  } catch {
    return;
  }
  void (async () => {
    await ensureStudyRuntime();
    reply({ ok: true });
  })().catch(() => reply({ ok: false }));
  return true;
});
