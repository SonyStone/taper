import { expect, it } from 'vitest';
import { boxPlaces, snapLines, snapped } from './snapShapes';

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

it('takes the shortest way to a line within reach, on each axis by itself', () => {
  const lines = snapLines([box(0, 0, 100, 40), box(103, 200, 143, 240)]);
  const at = (moved: ReturnType<typeof box>, reach: number) => snapped(boxPlaces(moved), moved, lines, reach).by;
  // The left side is 1 from 103 and 2 from 100; the top is 5 from 40.
  expect(at(box(102, 45, 110, 51), 4)).toEqual({ x: 1, y: 0 });
  expect(at(box(102, 45, 110, 51), 5)).toEqual({ x: 1, y: -5 });
  // The middle meets the middle.
  expect(at(box(39, 100, 59, 110), 4)).toEqual({ x: 1, y: 0 });
  expect(at(box(300, 300, 310, 310), 4)).toEqual({ x: 0, y: 0 });
});

it('shows each line it is on, from the first to the last thing there', () => {
  const lines = snapLines([box(0, 0, 100, 40), box(0, 300, 10, 310)]);
  const moved = box(2, 100, 30, 120);
  expect(snapped(boxPlaces(moved), moved, lines, 4).guides).toEqual([{ from: { x: 0, y: 0 }, to: { x: 0, y: 310 } }]);
  // A side that a drag does not move is on no line, wherever it is.
  expect(snapped({ x: [], y: [98] }, box(0, 98, 0, 98), lines, 4).guides).toEqual([]);
});
