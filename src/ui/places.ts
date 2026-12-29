import {
  Archive as ArchiveIcon,
  BookOpenText,
  FolderDown,
  Home,
  PanelsTopLeft,
  Settings2,
  type LucideIcon,
} from "lucide-react";
import { modules } from "../modules/registry";
import type { Route } from "./context";

/** Zenrich places that can be a tab: every route except the Browser. */
export type Place = Exclude<Route, "browser">;

export const places: Place[] = [
  "today",
  "study",
  "library",
  "planner",
  "review",
  "assistant",
  "lectures",
  "archive",
  "collect",
  "toolkit",
  "guide",
  "settings",
];

export const isPlace = (view: string): view is Place =>
  (places as string[]).includes(view);

/** The tab title of each place. */
export const placeNames: Record<Place, string> = {
  today: "Today",
  planner: "Planner",
  library: "Library",
  review: "Review",
  assistant: "AI assistant",
  lectures: "Transcripts",
  study: "Study",
  archive: "Archive",
  collect: "Collect courses",
  toolkit: "Customize tools",
  guide: "Guide",
  settings: "Settings",
};

const fixed: Partial<Record<Place, LucideIcon>> = {
  today: Home,
  archive: ArchiveIcon,
  collect: FolderDown,
  toolkit: PanelsTopLeft,
  guide: BookOpenText,
  settings: Settings2,
};

export function placeIcon(place: Place): LucideIcon {
  return fixed[place] ?? modules.find((m) => m.id === place)?.icon ?? Home;
}

/** Places that are always available; the rest are tools that can be turned off. */
export const corePlaces: Place[] = [
  "today",
  "archive",
  "collect",
  "toolkit",
  "guide",
  "settings",
];
