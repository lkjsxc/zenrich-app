import { useEffect, useState } from "react";
import { X } from "lucide-react";

/** Updates wait for every workspace tab to close; never reload an active draft. */
export function UpdateNotice() {
  const [ready, setReady] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (
      !import.meta.env.PROD ||
      !("serviceWorker" in navigator) ||
      "__TAURI_INTERNALS__" in window ||
      !/^https?:$/.test(location.protocol)
    )
      return;

    let disposed = false;
    let cleanup = () => {};
    void navigator.serviceWorker
      .register(new URL("sw.js", document.baseURI))
      .then((registration) => {
        if (disposed) return;
        let installing: ServiceWorker | null = null;
        const check = () => {
          if (registration.waiting && navigator.serviceWorker.controller) {
            setReady(true);
          }
        };
        const watch = () => {
          installing?.removeEventListener("statechange", check);
          installing = registration.installing;
          installing?.addEventListener("statechange", check);
          check();
        };
        let lastCheck = Date.now();
        const onFocus = () => {
          if (Date.now() - lastCheck < 60_000) return;
          lastCheck = Date.now();
          void registration.update().catch(() => {});
        };
        registration.addEventListener("updatefound", watch);
        window.addEventListener("focus", onFocus);
        watch();
        cleanup = () => {
          registration.removeEventListener("updatefound", watch);
          installing?.removeEventListener("statechange", check);
          window.removeEventListener("focus", onFocus);
        };
      })
      // Online use still works when browser policy disables offline storage.
      .catch(() => {});
    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  if (!ready || dismissed) return null;
  return (
    <aside className="update-notice" role="status">
      <div>
        <strong>An update is ready.</strong>
        <p>
          Finish your work, then close all Zenrich tabs or windows and reopen.
          Your saved work stays on this device.
        </p>
      </div>
      <button
        className="icon-button"
        aria-label="Dismiss update notice"
        onClick={() => setDismissed(true)}
      >
        <X size={18} />
      </button>
    </aside>
  );
}
