// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createPageZoom, nearestZoom } from './createPageZoom';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  vi.unstubAllGlobals();
});

it('tells the zoom of the page from how far the mouse goes on it and on the screen, anew once that changes', () => {
  vi.stubGlobal('devicePixelRatio', 1.5);
  const zoom = createRoot((stop) => ((dispose = stop), createPageZoom()));
  /** A move to `x` on the page, whose window lies `left` pixels into the screen. */
  const move = (x: number, by: number, pointerType = 'mouse', left = 37) => {
    const event = new MouseEvent('pointermove', { clientX: x, screenX: Math.round(left + x * by) });
    window.dispatchEvent(Object.assign(event, { pointerType }));
    flush();
  };

  move(10, 1.5);
  move(200, 1.5, 'pen');
  move(60, 1.5);
  expect(zoom()).toBeUndefined();
  move(115, 1.5);
  expect(zoom()).toBe(1.5);

  window.dispatchEvent(new Event('resize'));
  flush();
  expect(zoom()).toBe(1.5);
  vi.stubGlobal('devicePixelRatio', 1);
  window.dispatchEvent(new Event('resize'));
  flush();
  expect(zoom()).toBeUndefined();
  move(300, 1);
  move(190, 1);
  expect(zoom()).toBe(1);
});

it('takes positions in whole pixels for the zoom they come from', () => {
  for (const zoom of [0.75, 0.8, 0.9, 1, 1.1, 1.25]) {
    for (const off of [-1, 0, 1]) {
      expect(nearestZoom((100 * zoom + off) / 100)).toBe(zoom);
    }
  }
});
