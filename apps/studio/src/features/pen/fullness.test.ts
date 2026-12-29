import { curvePoint } from '@taperpaint/core/bezier';
import { expect, it } from 'vitest';
import { evenCurveOut, fillCurve, fullnessOf, percentOf } from './fullness';
import { curveOf, distanceBetween, type PathLine } from './pathEdit';

/** A quarter of a circle of radius 100 around (0, 100), from its top to its right. */
const quarter = round(55.228, 55.228);

it('tells how full a curve is, the same for a quarter of any circle or ellipse', () => {
  const full = fullnessOf(quarter, 0)!;
  expect(full.shares![0]).toBeCloseTo(0.55228);
  expect(full.shares![1]).toBeCloseTo(0.55228);
  expect([percentOf(full), full.even]).toEqual(['55 %', true]);
  expect(full.outward.x).toBeCloseTo(Math.SQRT1_2);
  expect(full.outward.y).toBeCloseTo(-Math.SQRT1_2);
  const flatter = { ...quarter, nodes: quarter.nodes.map(({ x, y, in: before, out: after }) => ({ x: x * 3, y, ...(before && { in: { x: before.x * 3, y: before.y } }), ...(after && { out: { x: after.x * 3, y: after.y } }) })) };
  expect(percentOf(fullnessOf(flatter, 0)!)).toBe('55 %');
});

it('makes a curve fuller without turning its handles, up to where they meet, and never without any', () => {
  const fuller = fillCurve(quarter, 0, 1.5);
  expect(fuller.nodes).toEqual([{ x: 0, y: 0, out: { x: expect.closeTo(82.842), y: 0 } }, { x: 100, y: 100, in: { x: 100, y: expect.closeTo(17.158) } }]);
  expect(percentOf(fullnessOf(fillCurve(quarter, 0, 10), 0)!)).toBe('100 %');
  // The other end of the line, and handles that already cross, stay as they are.
  const over = round(120, 50);
  expect(fillCurve(over, 0, 2)).toEqual(over);
  expect(fillCurve(over, 0, 0.5).nodes[0]!.out).toEqual({ x: 60, y: 0 });
  for (const factor of [0, -3]) {
    expect(fillCurve(quarter, 0, factor).nodes[0]!.out!.x).toBeGreaterThan(1);
  }
});

it('evens the handles out, the curve staying about as full', () => {
  const uneven = round(90, 30);
  expect(fullnessOf(uneven, 0)!.even).toBe(false);
  const even = evenCurveOut(uneven, 0);
  expect(even.nodes).toEqual(round(60, 60).nodes);
  expect(evenCurveOut(even, 0)).toBe(even);
  // Half an ellipse has handles that never meet: there it is their lengths.
  const half: PathLine = { closed: false, nodes: [{ x: 0, y: 0, out: { x: 0, y: -80 } }, { x: 100, y: 0, in: { x: 100, y: -40 } }] };
  expect([fullnessOf(half, 0)!.shares, fullnessOf(half, 0)!.even]).toEqual([undefined, false]);
  const [, out, into] = curveOf(evenCurveOut(half, 0), 0);
  expect([out, into]).toEqual([{ x: 0, y: -60 }, { x: 100, y: -60 }]);
  expect(curvePoint(curveOf(fillCurve(half, 0, 2), 0), 0.5).y).toBeCloseTo(-90);
});

it('leaves curves alone that bend to both sides, are flat or lack a handle', () => {
  const [from, to] = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
  for (const nodes of [
    [{ ...from, out: { x: 30, y: 30 } }, { ...to, in: { x: 70, y: -30 } }],
    [{ ...from, out: { x: 30, y: 0 } }, { ...to, in: { x: 70, y: 0 } }],
    [{ ...from, out: { x: 30, y: 30 } }, to],
    [from, to],
    [{ ...from, out: { x: 30, y: 30 } }, { ...from, in: { x: -30, y: 30 } }]
  ]) {
    expect(fullnessOf({ closed: false, nodes }, 0)).toBeUndefined();
  }
});

it('works on the curve that closes a line', () => {
  const closed: PathLine = { closed: true, nodes: [{ x: 100, y: 100, in: { x: 100, y: 50 } }, { x: 0, y: 0, out: { x: 50, y: 0 } }] };
  const [, out, into] = curveOf(fillCurve(closed, 1, 1.2), 1);
  expect([out.x, into.y]).toEqual([60, 40]);
  expect(distanceBetween(fullnessOf(closed, 1)!.middle, { x: 75, y: 25 })).toBe(0);
});

/** A curve from (0, 0) to (100, 100) around the corner at (100, 0), its handles this long. */
function round(out: number, into: number): PathLine {
  return { closed: false, nodes: [{ x: 0, y: 0, out: { x: out, y: 0 } }, { x: 100, y: 100, in: { x: 100, y: 100 - into } }] };
}
