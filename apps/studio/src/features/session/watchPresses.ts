import { createEventListener } from '@solid-primitives/event-listener';
import { onCleanup, type Accessor } from 'solid-js';

/**
 * Tells whenever a pen, a finger or a mouse button is first down on `element`, and when the last of them has lifted,
 * wherever that is. Must be created within a Solid owner, whose end counts as a lift.
 */
export function watchPresses(element: Accessor<HTMLElement | undefined>, onChange: (pressed: boolean) => void) {
  const down = new Set<number>();
  createEventListener(element, 'pointerdown', ({ pointerId }) => {
    down.add(pointerId);
    if (down.size === 1) {
      onChange(true);
    }
  }, { capture: true, passive: true });
  createEventListener(window, ['pointerup', 'pointercancel'], (event) => {
    if (down.delete((event as PointerEvent).pointerId) && !down.size) {
      onChange(false);
    }
  }, { capture: true, passive: true });
  onCleanup(() => {
    if (down.size) {
      onChange(false);
    }
  });
}
