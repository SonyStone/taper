import { expect, it } from 'vitest';
import { areaFloats, markInstances, maxStrokeSteps, pointFloats, strokeFloats, strokeSteps } from './markInstances';

const line = { color: '#ff0000', width: 2 } as const;

it('draws neighbors of one kind at once and keeps the order of the others', () => {
  const { runs, strokes, points, areas } = markInstances([
    { kind: 'line', points: [0, 0, 10, 0, 10, 10], ...line },
    { kind: 'segments', points: [0, 0, 1, 1, 5, 5, 6, 6], ...line },
    { kind: 'segments', points: [], ...line },
    { kind: 'area', points: [0, 0, 1, 0, 1, 1, 0, 1], color: '#00ff00' },
    { kind: 'points', points: [3, 4, 5, 6, 7, 8], shape: 'circle', size: 9 },
    { kind: 'stem', at: [1, 2], offset: [0, -30], ...line },
    { kind: 'label', at: [0, 0], text: 'One', color: '#000000' },
    { kind: 'label', at: [0, 0], text: 'Two', color: '#000000' }
  ]);
  expect(runs).toEqual([
    { kind: 'stroke', first: 0, count: 4, bend: 0 },
    { kind: 'area', first: 0, count: 6, bend: 0 },
    { kind: 'point', first: 0, count: 3, bend: 0 },
    { kind: 'stroke', first: 4, count: 1, bend: 0 },
    { kind: 'texture', first: 0, count: 1, bend: 0 },
    { kind: 'texture', first: 1, count: 1, bend: 0 }
  ]);
  expect([strokes.length / strokeFloats, areas.length / areaFloats, points.length / pointFloats]).toEqual([5, 6, 3]);
});

it('joins a closed line to itself and leaves the ends of an open one', () => {
  const neighbors = (closed: boolean) => {
    const { strokes } = markInstances([{ kind: 'line', points: [0, 0, 10, 0, 10, 10], closed, ...line }]);
    return Array.from({ length: strokes.length / strokeFloats }, (_, index) => [...strokes.subarray(index * strokeFloats + 8, index * strokeFloats + 12)]);
  };
  expect(neighbors(false)).toEqual([[0, 0, 10, 10], [0, 0, 10, 10]]);
  expect(neighbors(true)).toEqual([[10, 10, 10, 10], [0, 0, 0, 0], [10, 0, 10, 0]]);
  const [repeated, plain] = [[0, 0, 10, 0, 10, 0, 10, 10, 0, 0], [0, 0, 10, 0, 10, 10]].map((points) =>
    markInstances([{ kind: 'line', points, closed: true, ...line }]).strokes);
  expect(repeated).toEqual(plain);
});

it('takes the heading of a curve from the first control point that is apart from its end', () => {
  const { strokes } = markInstances([{
    kind: 'curve', points: [0, 0, 0, 0, 5, 5, 10, 0, 10, 0, 20, 0, 20, 0], ...line
  }]);
  // After the first curve: its neighbor starts without a handle, so it heads for the end of its second one.
  expect([...strokes.subarray(10, 12)]).toEqual([20, 0]);
  // Before the second: the first arrives from its second control point.
  expect([...strokes.subarray(strokeFloats + 8, strokeFloats + 10)]).toEqual([5, 5]);
});

it('bends a curve into more pieces the closer it is seen, up to a limit', () => {
  expect(strokeSteps(0, 32)).toBe(1);
  expect(strokeSteps(40, 4)).toBe(2 * strokeSteps(40, 1) - 1);
  expect(strokeSteps(1e6, 32)).toBe(maxStrokeSteps);
});
