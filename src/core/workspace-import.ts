// Imports hold this origin-wide lock from the first file read through commit.
// Erasure takes the same lock, so neither operation can outlive the other.
let busy = false;
export async function withWorkspaceImport<T>(
  work: () => Promise<T>,
  message = "Another import or workspace erasure is in progress. Try again when it finishes.",
): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request(
      "zenrich-workspace-import",
      { ifAvailable: true },
      (lock) => {
        if (!lock) throw new Error(message);
        return work();
      },
    );
  if (busy) throw new Error(message);
  busy = true;
  try {
    return await work();
  } finally {
    busy = false;
  }
}
