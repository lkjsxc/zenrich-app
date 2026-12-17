import {
  AppWindow,
  GraduationCap,
  KeyRound,
  Landmark,
  Menu,
  X,
} from "lucide-react";
import { type UniversityBrowserView } from "../core/desktop-browser";
import { siteOf } from "../core/browser-tabs";

export function TabIcon({ view }: { view: UniversityBrowserView }) {
  if (view.loading)
    return <span className="browser-spinner" role="img" aria-label="Loading" />;
  const site = siteOf(view.address);
  const Icon =
    view.kind === "popup"
      ? AppWindow
      : site === "sign-in"
        ? KeyRound
        : site === "portal"
          ? Landmark
          : GraduationCap;
  return <Icon size={15} aria-hidden="true" />;
}

/** The narrow-screen navigation button. */
export function MenuButton({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      className="icon-button mobile-menu"
      aria-label="Toggle navigation"
      aria-expanded={open}
      aria-controls="workspace-navigation"
      onClick={onToggle}
    >
      {open ? <X /> : <Menu />}
    </button>
  );
}
