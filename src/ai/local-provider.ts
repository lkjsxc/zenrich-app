import type { Provider } from "../core/schema";

// A reserved, non-routable identity in existing connection records. The
// embedded server's ephemeral address never enters settings or the key store.
export const localProvider: Provider = {
  protocol: "openai",
  baseUrl: "https://local.zenrich.invalid",
  model: "NVIDIA-Nemotron-3.5-Bolt-E4B-UD-Q4_K_XL",
  maxTokens: 768,
  contextChars: 12000,
  instruction: "",
};

export const isLocalProvider = (p: Provider) =>
  p.baseUrl.replace(/\/+$/, "") === localProvider.baseUrl;

export function localSupported() {
  return (
    (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) ||
    (typeof location !== "undefined" &&
      location.protocol === "chrome-extension:" &&
      typeof chrome !== "undefined" &&
      !!chrome.runtime?.id)
  );
}
