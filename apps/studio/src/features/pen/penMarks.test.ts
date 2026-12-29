import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { expect, it } from 'vitest';
import type { PenView } from './createPen';
import { penMarks } from './penMarks';

const view: PenView = {
  lines: [{ closed: true, nodes: [
    { x: 0, y: 0 }, { x: 100, y: 0, in: { x: 60, y: -20 }, out: { x: 140, y: 20 }, smooth: true }, { x: 100, y: 100 }
  ] }],
  picks: [{ line: 0, node: 1, part: 'point' }], busy: false, note: undefined, box: undefined
};

it('shows every point, corners square and smooth ones round, and the handles of the picked one', () => {
  expect(points(view)).toEqual([
    { shape: 'circle', points: [60, -20, 140, 20] }, { shape: 'square', points: [0, 0, 100, 100] }, { shape: 'circle', points: [100, 0] }
  ]);
  expect(penMarks(view, 1).filter(({ kind }) => kind === 'curve')).toMatchObject([{ closed: true, points: { length: 20 } }, {}]);
});

it('leaves only what is dragged in view, and all points while a box picks some', () => {
  expect(points({ ...view, busy: true })).toEqual([{ shape: 'circle', points: [60, -20, 140, 20] }, { shape: 'circle', points: [100, 0] }]);
  expect(points({ ...view, busy: true, box: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }, { x: 0, y: 9 }] })).toHaveLength(3);
});

it('offers handles where a picked point has none and there is room, and names what a press would take', () => {
  const corner: PenView = { ...view, picks: [{ line: 0, node: 0, part: 'point' }] };
  const ghosts = (scale: number) => points(corner, scale).filter(({ shape, points }) => shape === 'circle' && points.length === 4);
  expect(ghosts(1)).toHaveLength(1);
  expect(ghosts(0.5)).toHaveLength(0);
  const labels = (hover: PenView['hover']) => penMarks({ ...corner, hover }, 1).flatMap((mark) => (mark.kind === 'label' ? [mark.text] : []));
  expect(labels({ kind: 'node', line: 0, node: 0 })).toEqual(['Corner']);
  expect(labels({ kind: 'close', line: 0, node: 0 })).toEqual(['Close the line']);
});

function points(view: PenView, scale = 1) {
  return penMarks(view, scale).flatMap((mark: CanvasMark) => (mark.kind === 'points' ? [{ shape: mark.shape, points: mark.points }] : []));
}
