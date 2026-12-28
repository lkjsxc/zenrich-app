import type { KeyboardEvent } from "react";

const mac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The names shown in hints, as printed on this computer's keyboard. */
export const SEND_KEY = mac ? "Cmd+Enter" : "Ctrl+Enter";
export const FOLLOW_KEY = mac ? "Option+Enter" : "Alt+Enter";

/**
 * Ctrl+Enter or Cmd+Enter sends; Enter alone stays a new line. Both work on
 * every system. The Enter that confirms Japanese input never sends.
 */
export const isSendKey = (e: KeyboardEvent) =>
  e.key === "Enter" &&
  (e.ctrlKey || e.metaKey) &&
  !e.altKey &&
  !e.shiftKey &&
  !e.nativeEvent.isComposing;

/** For a text box inside a form: the send key submits the form. */
export const submitOnSendKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
  if (!isSendKey(e)) return;
  e.preventDefault();
  e.currentTarget.form?.requestSubmit();
};
