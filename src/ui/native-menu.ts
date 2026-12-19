// On the desktop, small action menus are native menus. A native menu draws
// above the university pages, so a page stays visible while one is open; an
// HTML menu cannot overlap a native page, and every page had to hide for it.
import { invoke } from "@tauri-apps/api/core";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { Menu } from "@tauri-apps/api/menu";

export type NativeMenuItem = { label: string; run: () => void };

// The menu last shown; its items stay alive until the next menu opens, so a
// choice made just before the popup returns still runs.
let shown: Menu | null = null;

/** Show `items` as a native menu under `anchor`. */
export async function popupMenu(anchor: HTMLElement, items: NativeMenuItem[]) {
  const previous = shown;
  shown = null;
  void previous?.close().catch(() => {});
  const menu = await Menu.new({
    items: items.map((item) => ({
      text: item.label,
      action: () => item.run(),
    })),
  });
  shown = menu;
  const r = anchor.getBoundingClientRect();
  // Native menus are placed in window coordinates; on macOS the workspace
  // page starts below the title bar.
  const inset = await invoke<{ left: number; top: number }>("workspace_inset");
  await menu.popup(
    new LogicalPosition(r.left + inset.left, r.bottom + inset.top),
  );
}
