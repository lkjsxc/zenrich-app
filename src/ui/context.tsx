import { createContext, useContext } from "react";
import type { Note, Task, Card, Deck, Settings } from "../core/schema";
import type { Spot } from "./SearchResults";
export type Route =
  | "today"
  | "browser"
  | "planner"
  | "library"
  | "review"
  | "assistant"
  | "lectures"
  | "archive"
  | "collect"
  | "study"
  | "toolkit"
  | "guide"
  | "settings";
export type AppContextType = {
  notes: Note[];
  tasks: Task[];
  cards: Card[];
  /** Decks by name. */
  decks: Deck[];
  settings: Settings;
  route: Route;
  query: string;
  setQuery: (q: string) => void;
  noteId: string | null;
  /** `spot`: the place in its text to show, as found by a search. */
  openNote: (id: string | null, spot?: Spot) => void;
  spot?: Spot;
  /** Open Library with this page selected (or the list, when null). */
  openInLibrary: (id: string | null) => void;
  go: (r: Route) => void;
  notify: (text: string) => void;
  run: (fn: () => Promise<unknown>, success?: string) => Promise<boolean>;
};
export const AppContext = createContext<AppContextType>(null!);
export const useApp = () => useContext(AppContext);
