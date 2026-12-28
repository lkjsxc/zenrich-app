import { createPageVolume } from "./page-volume";

declare global {
  var __zenrichVolume: ReturnType<typeof createPageVolume> | undefined;
}
// A second injection into the same document keeps its listeners.
globalThis.__zenrichVolume ??= createPageVolume(document);
