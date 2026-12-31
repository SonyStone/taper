import { expect, it } from 'vitest';
import { canvasPointer, type CanvasPointerState } from './canvasPointer';
import { cursors, ringCursor, type CursorName } from './cursors';

const brush = { size: 40, square: false };
const large = { size: 127, square: false };
/** Every combination of what the canvas can be asked to show a pointer for. */
const states = (['open', 'closed', undefined] as const).flatMap((hand) =>
  [true, false].flatMap((busy) =>
    ([undefined, 'cross', 'arrow', 'move'] as const).flatMap((at) =>
      (['arrow', 'cross', 'pen', brush, { size: 900, square: false }, { size: 16, square: true }] as const).flatMap((tool) =>
        (['mouse', 'pen', 'drawing-pen', undefined] as const).flatMap((by) =>
          [true, false].flatMap((over) =>
            [true, false].flatMap((inside) =>
              [undefined, 1, 2].map((zoom): CanvasPointerState => ({ hand, busy, at, tool, by, over, inside, zoom })))))))));

it('hides the pointer of the system only for a ring, or for a pen that draws without one', () => {
  for (const state of states) {
    const { cursor, ring } = canvasPointer(state);
    expect(cursor, JSON.stringify(state)).toBeTruthy();
    if (cursor === 'none' && !ring) {
      expect(state, 'only the tip of a pen').toMatchObject({ by: 'drawing-pen', hand: undefined, busy: false, at: undefined, tool: { size: expect.any(Number) } });
    }
    if (ring) {
      expect(state.over, 'a ring needs a place').toBe(true);
    }
  }
});

it.each([
  ['a brush under a mouse', {}, ringCursor(brush, 1)!, undefined],
  ['a brush under a mouse as large as the page is zoomed', { zoom: 1.5 }, ringCursor({ size: 60, square: false }, 1)!, undefined],
  ['a brush under a mouse at the edge of the canvas', { inside: false }, 'none', brush],
  ['a brush under a mouse before the zoom of the page is known', { zoom: undefined }, 'none', brush],
  ['a brush larger than a picture can be', { tool: large }, cursors.cross, large],
  ['a brush under a pen', { by: 'pen' }, 'none', brush],
  ['a tool without a brush', { tool: 'cross' }, cursors.cross, undefined],
  ['a brush beside a box that is transformed', { at: 'arrow' }, cursors.arrow, undefined],
  ['a brush while a color is picked', { at: 'cross' }, cursors.cross, undefined],
  ['a brush before the drawing is there', { busy: true }, 'progress', undefined],
  ['a hand over all of that', { busy: true, at: 'arrow', hand: 'open' }, cursors.grab, undefined],
  ['a hand that moves the view', { hand: 'closed' }, cursors.grabbing, undefined],
  ['a brush no pointer came near yet', { by: undefined, over: false }, cursors.cross, undefined]
] satisfies [string, Partial<CanvasPointerState>, string, typeof brush | undefined][])('shows %s', (_, state, cursor, ring) => {
  const tool: CursorName | typeof brush = brush;
  expect(canvasPointer({ hand: undefined, busy: false, at: undefined, tool, by: 'mouse', over: true, inside: true, zoom: 1, ...state })).toEqual({ cursor, ring });
});
