// A small action menu under an icon button. It uses the tile menu's look
// (.menu-popover) and keyboard: arrows move, Escape closes, Tab leaves.
// The native page cannot be overlapped, so it hides while the menu is open.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { useCoversBrowser } from "./browser-state";

export type MenuItem = {
  label: string;
  icon: ReactNode;
  run: () => void;
  danger?: boolean;
};

export function MenuButton({
  label,
  items,
}: {
  /** Names the button and the menu, e.g. "Deck actions". */
  label: string;
  items: MenuItem[];
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useCoversBrowser(open);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (e: PointerEvent) => {
      if (
        !menu.current?.contains(e.target as Node) &&
        !button.current?.contains(e.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  return (
    <div className="menu-anchor">
      <button
        type="button"
        ref={button}
        className="icon-button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis size={18} />
      </button>
      {open && (
        <div
          className="menu-popover"
          role="menu"
          ref={menu}
          aria-label={label}
          onKeyDown={(e) => {
            const buttons = [
              ...(menu.current?.querySelectorAll<HTMLButtonElement>("button") ??
                []),
            ];
            const i = buttons.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            if (e.key === "Escape") {
              e.stopPropagation();
              close();
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              buttons[(i + step + buttons.length) % buttons.length]?.focus();
            } else if (e.key === "Tab") close(false);
          }}
        >
          {items.map((item) => (
            <button
              type="button"
              role="menuitem"
              key={item.label}
              className={item.danger ? "danger" : undefined}
              onClick={() => {
                // Keep focus on the page: the item may open a dialog that
                // returns focus to whatever was focused when it opened.
                close();
                item.run();
              }}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
