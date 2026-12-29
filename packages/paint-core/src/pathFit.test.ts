import { expect, it } from 'vitest';
import { curvePoint, nearestOnCurve, type Curve } from './bezier';
import type { Point } from './camera';
import { fitPath } from './pathFit';
import type { VectorNode } from './vectorShapes';

/** A hand that shakes by up to `by`, the same way every time. */
function shaken(points: readonly Point[], by: number): Point[] {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  return points.map(({ x, y }) => ({ x: x + random() * by, y: y + random() * by }));
}

const line = (from: Point, to: Point, count = 60) =>
  Array.from({ length: count + 1 }, (_, index) => ({ x: from.x + ((to.x - from.x) * index) / count, y: from.y + ((to.y - from.y) * index) / count }));

it('makes a straight line of one drawn almost straight, and corners of sharp turns only', () => {
  expect(fitPath(shaken(line({ x: 0, y: 0 }, { x: 200, y: 40 }), 0.8), 2)).toHaveLength(2);
  const zigzag = [...line({ x: 0, y: 0 }, { x: 100, y: 0 }), ...line({ x: 100, y: 0 }, { x: 100, y: 100 }), ...line({ x: 100, y: 100 }, { x: 0, y: 60 })];
  const nodes = fitPath(shaken(zigzag, 0.5), 2);
  expect(nodes).toHaveLength(4);
  expect(nodes.some(({ in: into, out, smooth }) => into || out || smooth)).toBe(false);
  expect(Math.hypot(nodes[1]!.x - 100, nodes[1]!.y)).toBeLessThan(3);
});

it('follows a curved stroke with few smooth points, within the tolerance', () => {
  const wave = Array.from({ length: 300 }, (_, index) => ({ x: index * 2, y: Math.sin(index / 25) * 60 }));
  const nodes = fitPath(wave, 1.5);
  expect(nodes.length).toBeLessThan(10);
  expect(nodes.slice(1, -1).every(({ smooth, in: into, out }) => smooth && into && out)).toBe(true);
  const curves = curvesOf(nodes, false);
  expect(Math.max(...wave.map((point) => Math.min(...curves.map((curve) => nearestOnCurve(curve, point).distance))))).toBeLessThan(1.6);
  // More tolerance, fewer points.
  expect(fitPath(wave, 10).length).toBeLessThan(nodes.length);
});

it('closes a round smoothly, and a drawn square with its corners', () => {
  const circle = Array.from({ length: 200 }, (_, index) => ({ x: 100 + Math.cos(index / 32) * 80, y: 100 + Math.sin(index / 32) * 80 }));
  const round = fitPath(circle, 1.5, true);
  expect(round.every(({ smooth }) => smooth)).toBe(true);
  expect(round.length).toBeLessThan(8);
  for (const curve of curvesOf(round, true)) {
    for (const t of [0, 0.25, 0.5, 0.75]) {
      const { x, y } = curvePoint(curve, t);
      expect(Math.abs(Math.hypot(x - 100, y - 100) - 80)).toBeLessThan(2.5);
    }
  }

  const corners = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  const square = corners.flatMap((corner, index) => line(corner, corners[(index + 1) % 4]!));
  expect(fitPath(shaken(square, 0.4), 2, true).filter(({ smooth }) => !smooth)).toHaveLength(4);
});

it('has one point for a dot and two for a stroke as short as the tolerance allows', () => {
  expect(fitPath([], 2)).toEqual([]);
  expect(fitPath([{ x: 5, y: 5 }, { x: 5, y: 5 }], 2)).toEqual([{ x: 5, y: 5 }]);
  expect(fitPath([{ x: 0, y: 0 }, { x: 1.5, y: 0 }], 2)).toEqual([{ x: 0, y: 0 }, { x: 1.5, y: 0 }]);
});

function curvesOf(nodes: readonly VectorNode[], closed: boolean): Curve[] {
  return nodes.slice(0, closed ? undefined : -1).map((node, index) => {
    const next = nodes[(index + 1) % nodes.length]!;
    return [node, node.out ?? node, next.in ?? next, next];
  });
}
