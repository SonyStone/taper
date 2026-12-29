import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { aligned, movedBeside, reordered, type Alignment, type OrderStep } from './arrangeShapes';

const box = (id: string, x: number, y: number, width = 10, height = 10): VectorShape => ({
  id, geometry: { kind: 'rect', width, height }, matrix: [1, 0, 0, 1, x, y], fill: '#000000'
});

it('steps past the next shape that is met, and nowhere where none is', () => {
  const shapes = [box('a', 0, 0), box('far', 100, 0), box('b', 5, 0), box('c', 5, 5)];
  const order = (chosen: string[], step: OrderStep) => reordered(shapes, new Set(chosen), step)?.map(({ id }) => id).join(' ');
  expect(order(['a'], 'forward')).toBe('far b a c');
  expect(order(['c'], 'backward')).toBe('a far c b');
  expect(order(['a'], 'front')).toBe('far b c a');
  expect(order(['c'], 'back')).toBe('c a far b');
  expect([order(['c'], 'forward'), order(['c'], 'front'), order(['far'], 'forward'), order(['a'], 'back')]).toEqual([undefined, undefined, undefined, undefined]);
  // Shapes that only touch do not cover each other.
  expect(reordered([box('a', 0, 0), box('b', 10, 0)], new Set(['a']), 'forward')).toBeUndefined();
});

it('keeps several in their order, also where only one of them meets the next', () => {
  const shapes = [box('a', 0, 0), box('b', 100, 0), box('x', 5, 0), box('y', 0, 5)];
  const order = (chosen: string[], step: OrderStep) => reordered(shapes, new Set(chosen), step)?.map(({ id }) => id).join(' ');
  expect(order(['a', 'b'], 'forward')).toBe('x a b y');
  expect(order(['a', 'b'], 'front')).toBe('x y a b');
  expect(order(['x', 'y'], 'backward')).toBe('x y a b');
  expect(order(['a', 'b', 'x', 'y'], 'front')).toBeUndefined();
});

it('puts shapes right beside another one, in their order', () => {
  const shapes = ['a', 'b', 'c', 'd'].map((id) => box(id, 0, 0));
  const order = (chosen: string[], target: string, side: 'above' | 'below') => movedBeside(shapes, new Set(chosen), target, side)?.map(({ id }) => id).join('');
  expect([order(['a'], 'c', 'above'), order(['d'], 'b', 'below'), order(['d', 'a'], 'b', 'above')]).toEqual(['bcad', 'adbc', 'badc']);
  // Where they are already, and beside one of their own.
  expect([order(['b'], 'a', 'above'), order(['b'], 'c', 'below'), order(['a', 'b'], 'b', 'above')]).toEqual([undefined, undefined, undefined]);
});

it('lines shapes up within the box around them, by their outlines', () => {
  const shapes = [box('a', 0, 0), { ...box('b', 40, 20, 20, 30), stroke: { color: '#000000', width: 8 } }];
  const places = (how: Alignment) => aligned(shapes, how)?.map(({ matrix }) => [matrix[4], matrix[5]]);
  expect(places('left')).toEqual([[0, 0], [0, 20]]);
  expect(places('center')).toEqual([[25, 0], [20, 20]]);
  expect(places('right')).toEqual([[50, 0], [40, 20]]);
  expect(places('top')).toEqual([[0, 0], [40, 0]]);
  expect(places('middle')).toEqual([[0, 20], [40, 10]]);
  expect(places('bottom')).toEqual([[0, 40], [40, 20]]);
  expect([aligned(shapes, 'gaps-x'), aligned([shapes[0]!], 'left'), aligned(aligned(shapes, 'middle')!, 'middle')]).toEqual([undefined, undefined, undefined]);
});

it('evens out gaps in the order the shapes lie in, whatever their order on the layer', () => {
  const across = aligned([box('c', 90, 0), box('a', 0, 7), box('b', 12, 0, 20)], 'gaps-x')!;
  expect(across.map(({ matrix }) => [matrix[4], matrix[5]])).toEqual([[90, 0], [0, 7], [40, 0]]);
  const down = aligned([box('a', 0, 0, 10, 20), box('b', 0, 10, 10, 20), box('c', 0, 30, 10, 10)], 'gaps-y')!;
  expect(down.map(({ matrix }) => matrix[5])).toEqual([0, 15, 30].map((y, index) => (index === 1 ? expect.closeTo(y) : y)));
});
