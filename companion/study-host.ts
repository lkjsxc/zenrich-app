const runtimeUrl = () => chrome.runtime.getURL("workspace/study-runtime.html");
let creating: Promise<void> | undefined;
export function ensureStudyRuntime() {
  if (!creating)
    creating = (async () => {
      if (!(await chrome.offscreen.hasDocument()))
        await chrome.offscreen.createDocument({
          url: "workspace/study-runtime.html",
          reasons: [
            chrome.offscreen.Reason.DOM_PARSER,
            chrome.offscreen.Reason.WORKERS,
            chrome.offscreen.Reason.BLOBS,
          ],
          justification:
            "Extract lecture HTML/PDF/image text and run OCR workers for the explicitly started Study session.",
        });
    })().finally(() => {
      creating = undefined;
    });
  return creating;
}
export async function closeStudyRuntime() {
  if (await chrome.offscreen.hasDocument())
    await chrome.offscreen.closeDocument();
}
const protectionKey = "studyProtectedTab";
export async function protectStudyTab(tabId: number) {
  const saved = (await chrome.storage.session.get(protectionKey))[
    protectionKey
  ] as { id: number; autoDiscardable: boolean } | undefined;
  if (saved?.id === tabId) return;
  await releaseStudyTab();
  const tab = await chrome.tabs.get(tabId);
  await chrome.storage.session.set({
    [protectionKey]: { id: tabId, autoDiscardable: tab.autoDiscardable },
  });
  await chrome.tabs.update(tabId, { autoDiscardable: false });
}
export async function releaseStudyTab() {
  const saved = (await chrome.storage.session.get(protectionKey))[
    protectionKey
  ] as { id: number; autoDiscardable: boolean } | undefined;
  if (!saved) return;
  await chrome.tabs
    .update(saved.id, { autoDiscardable: saved.autoDiscardable })
    .catch(() => {});
  await chrome.storage.session.remove(protectionKey);
}
export function installNativeRelay() {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "zenrich.archive.native") return;
    if (
      port.sender?.id !== chrome.runtime.id ||
      port.sender?.url !== runtimeUrl()
    ) {
      port.disconnect();
      return;
    }
    const native = chrome.runtime.connectNative("com.lkjsxc.zenrich");
    port.onMessage.addListener((message) => {
      try {
        native.postMessage(message);
      } catch {
        port.disconnect();
      }
    });
    native.onMessage.addListener((message) => {
      try {
        port.postMessage(message);
      } catch {
        native.disconnect();
      }
    });
    port.onDisconnect.addListener(() => native.disconnect());
    native.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      port.disconnect();
    });
  });
}
