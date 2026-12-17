import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import "./ui/styles.css";
// Apply the remembered theme before first paint; settings confirm it once loaded.
try {
  const remembered = localStorage.getItem("zenrich-theme");
  if (remembered === "light" || remembered === "dark")
    document.documentElement.dataset.theme = remembered;
} catch {
  /* Falls back to the system theme. */
}
class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <main className="recovery">
        <h1>Let’s get you back to learning.</h1>
        <p>
          Zenrich couldn’t open this view. Your local data has not been cleared.
        </p>
        <button onClick={() => location.reload()}>Reload workspace</button>
      </main>
    ) : (
      this.props.children
    );
  }
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
