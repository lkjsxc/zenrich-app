/** Private extension ports. Requests are correlated; disconnects reject in-flight work. */
export function portRPC(
  port: chrome.runtime.Port,
  onEvent: (message: any) => void,
) {
  const pending = new Map<
    string,
    {
      resolve: (data: any) => void;
      reject: (error: Error) => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  port.onMessage.addListener((m) => {
    if (m?.type !== "reply") {
      onEvent(m);
      return;
    }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    m.error ? p.reject(new Error(m.error)) : p.resolve(m.data);
  });
  const cancel = (
    reason = "Connection closed. Your saved position is retained.",
  ) => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    pending.clear();
  };
  port.onDisconnect.addListener(() => cancel());
  const call = (
    type: string,
    data: Record<string, unknown> = {},
    signal?: AbortSignal,
    timeout = 15000,
  ): Promise<any> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error("Stopped."));
      const id = crypto.randomUUID();
      const abort = () => {
        pending.delete(id);
        clearTimeout(timer);
        reject(new Error("Stopped."));
      };
      const timer = timeout
        ? setTimeout(() => {
            pending.delete(id);
            signal?.removeEventListener("abort", abort);
            reject(
              new Error(
                "The extension did not respond. Reload the page and resume.",
              ),
            );
          }, timeout)
        : undefined;
      pending.set(id, {
        resolve: (x) => {
          signal?.removeEventListener("abort", abort);
          resolve(x);
        },
        reject: (e) => {
          signal?.removeEventListener("abort", abort);
          reject(e);
        },
        timer,
      });
      signal?.addEventListener("abort", abort, { once: true });
      try {
        port.postMessage({ ...data, type, id });
      } catch {
        abort();
      }
    });
  return { call, cancel };
}
