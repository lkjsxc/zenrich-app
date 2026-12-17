import { useSyncExternalStore } from "react";
import { credentials } from "./credentials";
export function useKeyState(id: string, base: string) {
  useSyncExternalStore(credentials.subscribe, credentials.snapshot);
  return credentials.status(id, base);
}
