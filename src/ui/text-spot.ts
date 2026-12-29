// Where a stretch of a text box's text is drawn. A text box cannot say so
// itself: a hidden copy that ends at the place is measured instead.
export type SpotBox = { top: number; height: number };

export function spotBox(
  el: HTMLTextAreaElement,
  { start, end }: { start: number; end: number },
): SpotBox {
  const copy = el.cloneNode() as HTMLTextAreaElement;
  copy.removeAttribute("id");
  copy.setAttribute("aria-hidden", "true");
  copy.tabIndex = -1;
  Object.assign(copy.style, {
    position: "absolute",
    visibility: "hidden",
    height: "0",
    minHeight: "0",
    // The same line breaks, also when the box itself has a scroll bar.
    width: `${el.clientWidth}px`,
    boxSizing: "border-box",
    overflow: "hidden",
  });
  el.after(copy);
  const style = getComputedStyle(el);
  const line = parseFloat(style.lineHeight) || 24;
  const below = parseFloat(style.paddingBottom) || 0;
  /** The bottom of the line that holds the character before `at`. */
  const bottom = (at: number) => {
    copy.value = el.value.slice(0, at);
    return copy.scrollHeight - below;
  };
  // One character on: at the start of a line the copy must already be on it.
  const top = bottom(start + 1) - line;
  const height = bottom(Math.max(end, start + 1)) - top;
  copy.remove();
  return { top, height };
}
