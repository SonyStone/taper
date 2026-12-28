import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal } from 'solid-js';

/** CSS pixels at the bottom of the window that an on-screen keyboard covers. Must be created within a Solid owner. */
export function createKeyboardInset(): () => number {
  const viewport = window.visualViewport;
  const covered = () => (viewport ? Math.max(0, window.innerHeight - viewport.height * viewport.scale - viewport.offsetTop) : 0);
  const [inset, setInset] = createSignal(covered());
  if (viewport) {
    createEventListener(viewport, 'resize', () => setInset(covered()));
    createEventListener(viewport, 'scroll', () => setInset(covered()));
  }

  return inset;
}
