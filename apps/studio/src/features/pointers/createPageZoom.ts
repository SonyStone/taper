import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal } from 'solid-js';

/**
 * What the browser's own zoom enlarges the page by. Chrome leaves pictures of the pointer as they are then, so one that
 * has the size of something on the page needs to be larger by it. No property tells the zoom, but the mouse does: it goes
 * as many pixels on the page as it goes on the screen, divided by the zoom. Undefined until it went far enough to tell the
 * zooms browsers have apart, and again once the density of the page changes. Must be created within a Solid owner.
 */
export function createPageZoom() {
  const [zoom, setZoom] = createSignal<number>();
  let density = devicePixelRatio;
  let from: PointerEvent | undefined;
  let known = false;

  createEventListener(window, 'pointermove', (event) => {
    if (known || event.pointerType !== 'mouse') {
      return;
    }

    from ??= event;
    const across = Math.hypot(event.clientX - from.clientX, event.clientY - from.clientY);
    const moved = Math.hypot(event.screenX - from.screenX, event.screenY - from.screenY);
    if (across >= farEnough && moved > 0) {
      known = true;
      setZoom(nearestZoom(moved / across));
    }
  }, { passive: true });
  createEventListener(window, 'resize', () => {
    if (devicePixelRatio !== density) {
      density = devicePixelRatio;
      from = undefined;
      known = false;
      setZoom(undefined);
    }
  });

  return zoom;
}

/** The zoom of a browser nearest to what was measured. */
export function nearestZoom(measured: number): number {
  const off = (zoom: number) => Math.abs(Math.log(zoom / measured));
  return zooms.reduce((best, zoom) => (off(zoom) < off(best) ? zoom : best));
}

/** Those of Chrome. */
const zooms = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** CSS pixels over which positions rounded to whole pixels still tell the nearest two of these zooms apart. */
const farEnough = 100;
