// This is a device preference, never a user-supplied filename or download URL.
export const defaultModelId = "nemotron-bolt";
const key = "zenrich.localModel";
let current = defaultModelId;
try {
  current = localStorage.getItem(key) || defaultModelId;
} catch {
  /* Ephemeral profile */
}
export const selectedModelId = () => current;
export function rememberModel(id: string) {
  current = id;
  try {
    localStorage.setItem(key, id);
  } catch {
    /* Still selected until close. */
  }
}
export const modelParams = (id = current) =>
  id === defaultModelId ? {} : { model: id };
