/** Scrolls `list` just enough to show what lies from `top` to `bottom` of the page. Unlike `scrollIntoView` it leaves the board around the list alone. */
export function revealIn(list: Element, { top, bottom }: { top: number; bottom: number }) {
  const shown = list.getBoundingClientRect();
  if (top < shown.top) {
    list.scrollTop -= shown.top - top;
  } else if (bottom > shown.bottom) {
    list.scrollTop += Math.min(bottom - shown.bottom, top - shown.top);
  }
}
