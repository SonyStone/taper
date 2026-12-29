/** Puts an open popover below `button`, centered on it, or above it when it does not fit below; inside the window. */
export function placePopover(button: HTMLElement, popover: HTMLElement): void {
  const anchor = button.getBoundingClientRect();
  const { width, height } = popover.getBoundingClientRect();
  const below = anchor.bottom + gap;
  const top = below + height <= window.innerHeight - margin ? below : Math.max(margin, anchor.top - gap - height);
  const left = Math.min(window.innerWidth - margin - width, Math.max(margin, anchor.left + anchor.width / 2 - width / 2));
  popover.style.top = `${top}px`;
  popover.style.left = `${left}px`;
}

/** CSS pixels between the button and its popover, and kept clear at the window's edges. */
const gap = 6;
const margin = 8;
