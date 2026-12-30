import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { nearOutline } from './nearOutline';

const box: VectorShape = { id: 'box', geometry: { kind: 'rect', width: 100, height: 60 }, matrix: [0, 1, -1, 0, 100, 0], fill: '#ff0000' };
const circle: VectorShape = { id: 'circle', geometry: { kind: 'ellipse', width: 100, height: 100 }, matrix: [1, 0, 0, 1, 200, 0], fill: '#ff0000' };

it('finds a corner within reach before a nearer edge, else the nearest edge, and nothing inside or far off', () => {
  // Turned by a quarter the box goes from (40, 0) to (100, 100).
  expect(nearOutline([box, circle], { x: 97, y: 6 }, 10)).toEqual({ x: 100, y: 0 });
  const edge = nearOutline([box, circle], { x: 97, y: 40 }, 10)!;
  expect([edge.x, edge.y]).toEqual([expect.closeTo(100), expect.closeTo(40, 3)]);
  const round = nearOutline([box, circle], { x: 250 + 38, y: 50 + 38 }, 10)!;
  expect(Math.hypot(round.x - 250, round.y - 50)).toBeCloseTo(50, 1);
  expect(round.x - 250).toBeCloseTo(round.y - 50, 2);
  expect(nearOutline([box, circle], { x: 70, y: 50 }, 10)).toBeUndefined();
  expect(nearOutline([box, circle], { x: 150, y: 50 }, 10)).toBeUndefined();
  expect(nearOutline([], { x: 0, y: 0 }, 10)).toBeUndefined();
});
