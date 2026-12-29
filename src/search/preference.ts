const key = "zenrich.semanticSearch";
let enabled = false;
try {
  enabled = localStorage.getItem(key) === "on";
} catch {
  /* Memory-only profile. */
}
export const semanticEnabled = () => enabled;
export function enableSemantic(on: boolean) {
  enabled = on;
  try {
    if (on) localStorage.setItem(key, "on");
    else localStorage.removeItem(key);
  } catch {
    /* Memory-only profile. */
  }
}
