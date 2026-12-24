import { useSyncExternalStore } from "react";
import { credentials, type KeyState } from "./credentials";
export function useKeyState(id: string, base: string) {
  useSyncExternalStore(credentials.subscribe, credentials.snapshot);
  return credentials.status(id, base);
}
export function keyLabel(state: KeyState) {
  if (state === "Saved") return "Key saved";
  if (state === "Session only") return "Key for this session";
  if (state === "Not set") return "No key yet";
  if (state === "Optional") return "Key optional";
  return state;
}
