import { expect, it } from 'vitest';
import { curvePoint, fitCurve, nearestOnCurve, splitCurve, type Curve } from './bezier';

const arch: Curve = [{ x: 0, y: 0 }, { x: 0, y: -40 }, { x: 40, y: -40 }, { x: 40, y: 0 }];

it('splits a curve into two that lie on it', () => {
  const [before, after] = splitCurve(arch, 0.3);
  expect(before[3]).toEqual(after[0]);
  for (const t of [0, 0.25, 0.7, 1]) {
    expect(near(curvePoint(before, t), curvePoint(arch, t * 0.3))).toBe(true);
    expect(near(curvePoint(after, t), curvePoint(arch, 0.3 + t * 0.7))).toBe(true);
  }
});

it('finds the nearest point of a curve, its ends exactly', () => {
  const on = curvePoint(arch, 0.37);
  const found = nearestOnCurve(arch, on);
  expect(found.t).toBeCloseTo(0.37, 4);
  expect(found.distance).toBeLessThan(1e-3);
  expect(nearestOnCurve(arch, { x: 20, y: -100 })).toMatchObject({ t: expect.closeTo(0.5, 4), distance: expect.closeTo(70, 4) });
  expect(nearestOnCurve(arch, { x: -5, y: 30 })).toMatchObject({ t: 0, point: { x: 0, y: 0 } });
  expect(nearestOnCurve(arch, { x: 45, y: 30 })).toMatchObject({ t: 1, point: { x: 40, y: 0 } });
});

it('finds a curve again from points on it, however unevenly they lie', () => {
  const points = Array.from({ length: 41 }, (_, index) => curvePoint(arch, (index / 40) ** 2));
  const [, out, into] = fitCurve(points, { x: 0, y: -1 }, { x: 0, y: -1 });
  expect([out.x, out.y, into.x, into.y].map((value) => Math.round(value * 10) / 10 + 0)).toEqual([0, -40, 40, -40]);
  // Points on a straight line say nothing about how far a curve is pulled.
  expect(fitCurve([{ x: 0, y: 0 }, { x: 30, y: 0 }], { x: 1, y: 0 }, { x: -1, y: 0 })).toEqual([
    { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 0 }
  ]);
});

function near(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y) < 1e-9;
}
