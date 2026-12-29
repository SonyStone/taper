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

it('has a grip between the handles of a curve, clear of them and of the curve, where there is room', () => {
  const arc = (out: number, into: number): PenView => ({
    ...view, picks: [{ line: 0, node: 0, part: 'point' }],
    lines: [{ closed: false, nodes: [{ x: 0, y: 0, out: { x: out, y: 0 } }, { x: 100, y: 100, in: { x: 100, y: 100 - into } }] }]
  });
  const grip = (view: PenView, scale = 1) => points(view, scale).find(({ shape }) => shape === 'diamond')?.points;
  // From nearby it is on the line between the handles, from afar the curve would be too near to that.
  expect(grip(arc(40, 40), 4)).toEqual([expect.closeTo(70), expect.closeTo(30)]);
  expect(Math.hypot(grip(arc(40, 40))![0]! - 65, grip(arc(40, 40))![1]! - 35)).toBeCloseTo(22);
  // Where both handles meet the grip would be under them.
  const [x, y] = grip(arc(100, 100))!;
  expect(Math.hypot(x! - 100, y!)).toBeCloseTo(22);
  expect(grip(arc(40, 40), 0.5)).toBeUndefined();
  expect(grip({ ...arc(40, 40), busy: true })).toBeUndefined();
  expect(grip({ ...arc(40, 40), busy: true, fills: { line: 0, curve: 0 } })).toBeDefined();
  const label = penMarks({ ...arc(40, 20), hover: { kind: 'fullness', line: 0, curve: 0 } }, 1).find((mark) => mark.kind === 'label');
  expect(label).toMatchObject({ text: 'Fullness, or tap to even it out' });
});

it('shows how much the lines bend that something is picked of', () => {
  const colors = (view: PenView) => penMarks(view, 1).flatMap((mark) => (mark.kind === 'segments' && mark.points.length > 20 ? [mark.color] : []));
  expect(colors(view)).toEqual([]);
  expect(colors({ ...view, comb: true })).toHaveLength(2);
  expect(colors({ ...view, comb: true, busy: true })).toHaveLength(2);
  expect(colors({ ...view, comb: true, picks: [] })).toEqual([]);
});

function points(view: PenView, scale = 1) {
  return penMarks(view, scale).flatMap((mark: CanvasMark) => (mark.kind === 'points' ? [{ shape: mark.shape, points: mark.points }] : []));
}
