import { isLocalProvider } from "../ai/local-provider";
import { useSyncExternalStore } from "react";
import { getSettings } from "../core/db";
import { credentials } from "../ai/credentials";
import { STUDY_VERSION, type RunRecord } from "./model";
import { portRPC } from "./rpc";
type State = {
  armed: boolean;
  connected: boolean;
  status: string;
  record?: RunRecord;
};
const READY_STATUS = "Ready. Start or resume on ZEN Study.";
let state: State = {
  armed: false,
  connected: false,
  status: READY_STATUS,
};
const listeners = new Set<() => void>();
const patch = (update: Partial<State>) => {
  state = { ...state, ...update };
  listeners.forEach((fn) => fn());
};
let rpc: ReturnType<typeof portRPC> | undefined;
let preparing: Promise<void> | undefined;
export const isExtension = () =>
  location.protocol === "chrome-extension:" &&
  typeof chrome !== "undefined" &&
  !!chrome.runtime?.id;
export function useStudySession() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => state,
  );
}
const receive = (message: any) => {
  if (message.type === "progress")
    patch({
      record: message.record,
      armed: ["running", "waiting"].includes(message.record.status),
      status: message.record.checkpoint.message,
    });
};
async function transferSessionKeys() {
  const settings = await getSettings();
  const profiles = [
    { id: "primary", provider: settings.provider },
    ...(settings.studyProviders ?? []),
  ];
  const entries = isLocalProvider(settings.provider)
    ? []
    : profiles
        .filter((p) => !isLocalProvider(p.provider))
        .filter(
          (p) =>
            credentials.status(p.id, p.provider.baseUrl) === "Session only",
        )
        .map((p) => ({
          id: p.id,
          base: p.provider.baseUrl,
          key: credentials.key(p.id, p.provider.baseUrl),
        }));
  await rpc?.call("session-keys", { entries });
}
// Keys only cross a validated extension-page port; content scripts never receive them.
credentials.subscribe(() => {
  if (state.connected) void transferSessionKeys().catch(() => {});
});
credentials.onInvalidate((id) => {
  void rpc?.call("invalidate-key", { profileId: id }).catch(() => {});
});
export function prepareStudy() {
  if (!isExtension() || state.connected) return Promise.resolve();
  if (preparing) return preparing;
  preparing = (async () => {
    if (!isLocalProvider((await getSettings()).provider))
      await credentials.restore();
    const port = chrome.runtime.connect({ name: "zenrich.study.view" });
    rpc = portRPC(port, (message) => {
      receive(message);
      if (message.type === "need-session-keys")
        void transferSessionKeys().catch(() => {});
    });
    port.onDisconnect.addListener(() => {
      patch({ connected: false, status: "Reconnecting to Study progress…" });
      setTimeout(() => {
        void prepareStudy();
      }, 1000);
    });
    const hello = await rpc.call("hello", { version: STUDY_VERSION });
    patch({ connected: true, status: READY_STATUS });
    if (hello.record) receive({ type: "progress", record: hello.record });
    await transferSessionKeys();
  })()
    .catch((e) =>
      patch({
        status: e instanceof Error ? e.message : "Could not connect to Study.",
      }),
    )
    .finally(() => {
      preparing = undefined;
    });
  return preparing;
}
export async function disableStudy(runId?: string) {
  await prepareStudy();
  if (!state.connected || !rpc) throw new Error(state.status);
  await rpc.call("stop", { runId });
}
