/** Coalesce notifications, including one that arrives while a state read is
 * still in flight. Only one reader per handle. */
export function changeSignal() {
  let changed = false;
  let resume: (() => void) | undefined;
  function notify() {
    changed = true;
    resume?.();
  }
  async function wait(timeout: number) {
    if (!changed)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(notify, timeout);
        resume = () => {
          clearTimeout(timer);
          resume = undefined;
          resolve();
        };
      });
    changed = false;
  }
  return { notify, wait };
}

export async function desktopChanges(
  name: "collection-changed" | "study-page-loaded",
  label?: string,
) {
  const signal = changeSignal();
  const stop = await import("@tauri-apps/api/event")
    .then(({ listen }) =>
      listen<string | null>(name, ({ payload }) => {
        if (!label || payload === label) signal.notify();
      }),
    )
    .catch(() => undefined);
  // A closed tab has no page-load event. Also recover from a lost listener.
  return { stop, wait: () => signal.wait(stop ? 1500 : 500) };
}
