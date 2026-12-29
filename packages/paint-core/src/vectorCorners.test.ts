import { expect, it } from 'vitest';
import { curvePoint, type Curve } from './bezier';
import type { Point } from './camera';
import { cornerArc, lineCurves, type CornerKind } from './vectorCorners';
import type { VectorNode } from './vectorShapes';

const corner = (radius: number, kind: CornerKind = 'round') => ({ corner: { radius, kind } });

it('rounds a right corner with a quarter of a circle that touches both sides', () => {
  const line = { closed: false, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0, ...corner(20) }, { x: 100, y: 100 }] };
  expect(cornerArc(line, 1)).toMatchObject({
    center: { x: expect.closeTo(80), y: expect.closeTo(20) }, radius: expect.closeTo(20), from: { x: 80, y: 0 }, to: { x: 100, y: expect.closeTo(20) }
  });
  const round = points(lineCurves(line)).filter(({ x, y }) => x > 80 && y < 20);
  expect(Math.max(...round.map((point) => Math.abs(distance(point, { x: 80, y: 20 }) - 20)))).toBeLessThan(0.01);
  // An end of an open line has nothing to round, nor does a point the line goes straight through.
  expect(cornerArc({ closed: false, nodes: [{ x: 0, y: 0, ...corner(20) }, { x: 9, y: 0 }] }, 0)).toBeUndefined();
  expect(cornerArc({ closed: false, nodes: [{ x: 0, y: 0 }, { x: 5, y: 0, ...corner(20) }, { x: 9, y: 0 }] }, 1)).toBeUndefined();
});

it('turns the round into the shape, or cuts the corner straight', () => {
  const nodes = (kind: CornerKind): VectorNode[] => [{ x: 0, y: 0 }, { x: 100, y: 0, ...corner(20, kind) }, { x: 100, y: 100 }];
  // The round mirrored over the line between its ends is around the corner itself.
  const inverted = points(lineCurves({ closed: false, nodes: nodes('inverted') })).filter(({ x, y }) => x > 80 && y > 0 && y < 20 && x < 100);
  expect(inverted.length).toBeGreaterThan(5);
  expect(Math.max(...inverted.map((point) => Math.abs(distance(point, { x: 100, y: 0 }) - 20)))).toBeLessThan(0.01);
  expect(lineCurves({ closed: false, nodes: nodes('cut') }).curves.map(([, , end]) => end)).toEqual([
    { x: 80, y: 0 }, { x: 100, y: expect.closeTo(20) }, { x: 100, y: 100 }
  ]);
});

it('is as large as there is room for, corners sharing the sides between them', () => {
  const square = (radius: number) => ({
    closed: true, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }].map((point) => ({ ...point, ...corner(radius) }))
  });
  const circle = lineCurves(square(500));
  expect(cornerArc(square(500), 0)!.radius).toBeCloseTo(50);
  expect(Math.max(...points(circle).map((point) => Math.abs(distance(point, { x: 50, y: 50 }) - 50)))).toBeLessThan(0.05);
  const [last] = circle.curves.slice(-1);
  expect(distance(last![2], circle.start)).toBeLessThan(1e-9);
  // Alone, a corner may take a whole side.
  const single = { closed: true, nodes: square(0).nodes.map((node, index) => (index ? { x: node.x, y: node.y } : { ...node, ...corner(500) })) };
  expect(cornerArc(single, 0)!.radius).toBeCloseTo(100);
});

it('touches curves too, within what they leave room for', () => {
  // Two arches that meet in a tip, pointing up.
  const tip = (radius: number) => ({
    closed: false,
    nodes: [
      { x: 0, y: 100, out: { x: 0, y: 40 } }, { x: 100, y: 0, in: { x: 60, y: 10 }, out: { x: 140, y: 10 }, ...corner(radius) }, { x: 200, y: 100, in: { x: 200, y: 40 } }
    ]
  });
  const arc = cornerArc(tip(15), 1)!;
  expect(arc.radius).toBe(15);
  expect(arc.center.x).toBeCloseTo(100, 3);
  expect([distance(arc.from, arc.center), distance(arc.to, arc.center)]).toEqual([expect.closeTo(15, 4), expect.closeTo(15, 3)]);
  const drawn = lineCurves(tip(15));
  let bend = 0;
  let from = drawn.start;
  let direction: Point | undefined;
  for (const [out, into, end] of drawn.curves) {
    const first = unit(from, out);
    if (direction) {
      bend = Math.max(bend, Math.abs(direction.x * first.y - direction.y * first.x));
    }

    direction = unit(into, end);
    from = end;
  }

  expect(bend).toBeLessThan(0.01);
  const most = cornerArc(tip(10_000), 1)!;
  expect(most.radius).toBeGreaterThan(15);
  expect(most.radius).toBeLessThan(10_000);
});

function points({ start, curves }: ReturnType<typeof lineCurves>): Point[] {
  let from = start;
  return curves.flatMap(([out, into, end]) => {
    const curve: Curve = [from, out, into, end];
    from = end;
    return Array.from({ length: 17 }, (_, step) => curvePoint(curve, step / 16));
  });
}

function unit(from: Point, to: Point): Point {
  const length = distance(from, to);
  return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
