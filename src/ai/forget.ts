// Erasing the workspace also stops running AI requests and drops the chat,
// summaries and suggested cards: they quote what was erased.
import { resetChat } from "./assistant-session";
import { forgetRuns } from "./runs";
import { setDrafts } from "../ui/review/model";

export function forgetAi() {
  forgetRuns();
  resetChat();
  setDrafts([]);
}
