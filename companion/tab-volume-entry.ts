import { startTabVolume } from "./tab-volume";

/** The tab's level; src-tauri/src/browser/volume.rs wraps this script. */
declare const __zenrichLevel: number;
startTabVolume(window, __zenrichLevel);
