import { curvePoint, nearestOnCurve, type Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { lineCurves } from '@taperpaint/core/vectorCorners';
import type { VectorNode } from '@taperpaint/core/vectorShapes';
import { createLineWidths, linePart } from '@taperpaint/core/vectorWidths';
import { loadGeometry } from '@taperpaint/geometry';
import { expect, it } from 'vitest';
import { cleanLine, pointsAlong, pointsBetween, toleranceOf } from './cleanPath';
import { curveCount, curveOf, distanceBetween, evenCurve, insertNode, type PathLine } from './pathEdit';

/** A hand-drawn arch: many short straight sides, and two feet with corners. */
const arch: PathLine = {
  closed: false,
  nodes: [{ x: -60, y: 0 }, ...Array.from({ length: 41 }, (_, step) => {
    const angle = Math.PI * (1 - step / 40);
    return { x: 100 + 100 * Math.cos(angle), y: -100 * Math.sin(angle) };
  }), { x: 260, y: 0 }]
};

it('goes nowhere farther than it may, with a few points that the line goes smoothly through, and keeps corners', async () => {
  const geometry = await loadGeometry();
  for (const [tolerance, most] of [[0.2, 7], [2, 6]] as const) {
    const cleaned = cleanLine(geometry, arch, tolerance, all(arch));
    expect(cleaned.nodes.length).toBeLessThanOrEqual(most);
    expect(farthest(cleaned, arch)).toBeLessThan(tolerance * 1.1);
    // The feet are straight and end in corners where they did.
    expect(cleaned.nodes[0]).toEqual({ x: -60, y: 0 });
    expect(cleaned.nodes.at(-1)).toEqual({ x: 260, y: 0 });
    expect(cleaned.nodes.at(1)).toMatchObject({ x: 0, y: expect.closeTo(0) });
    expect(cleaned.nodes.slice(2, -2).every(({ smooth }) => smooth)).toBe(true);
  }
});

it('brings back a curve that points were put on', async () => {
  const geometry = await loadGeometry();
  const curve: PathLine = { closed: false, nodes: [{ x: 0, y: 0, out: { x: 60, y: -90 } }, { x: 200, y: 40, in: { x: 120, y: 90 } }] };
  const more = [0.3, 0.5, 0.2].reduce((line, t, index) => insertNode(line, index, t), curve);
  expect(more.nodes).toHaveLength(5);
  const cleaned = cleanLine(geometry, more, 0.05, all(more));
  expect(cleaned.nodes).toHaveLength(2);
  expect(farthest(cleaned, curve)).toBeLessThan(0.05);
  expect(cleanLine(geometry, curve, 5, all(curve))).toBe(curve);
});

it('changes only the stretch between points, over the first one where that is shorter', async () => {
  const geometry = await loadGeometry();
  const sides: PathLine = { closed: true, nodes: [[0, 0], [50, 0], [100, 0], [100, 50], [100, 100], [50, 100], [0, 100], [0, 50]].map(([x, y]) => ({ x: x!, y: y! })) };
  const left = (picked: number[]) => cleanLine(geometry, sides, 0.1, pointsBetween(sides, picked)).nodes.map(({ x, y }) => [x, y]);
  expect(left([0, 2])).toEqual([[0, 0], [100, 0], [100, 50], [100, 100], [50, 100], [0, 100], [0, 50]]);
  // From the left side to the top one.
  expect(left([6, 0])).toEqual([[0, 0], [50, 0], [100, 0], [100, 50], [100, 100], [50, 100], [0, 100]]);
  expect(left([3])).toHaveLength(4);
  expect(left([0, 1, 2, 3, 4, 5, 6, 7])).toHaveLength(4);
  expect([...pointsBetween(arch, [9, 3, 5])]).toEqual([4, 5, 6, 7, 8]);
  expect(pointsBetween(arch, [])).toEqual(new Set());
  // A brush takes what it passes, between two places it is seen at as well.
  expect(pointsAlong(sides, { x: 40, y: -5 }, { x: 110, y: -5 }, 10)).toEqual([1, 2]);
  expect(left([])).toHaveLength(8);
});

it('keeps rounded corners as they look, though more room would let them grow', async () => {
  const geometry = await loadGeometry();
  // There is room for 30 up to the next point, not for the 80 asked for.
  const rounded: PathLine = { closed: true, nodes: [{ x: 0, y: 0, corner: { radius: 80, kind: 'round' } }, { x: 30, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }] };
  const cleaned = cleanLine(geometry, rounded, 1, all(rounded));
  expect(cleaned.nodes).toHaveLength(4);
  expect(cleaned.nodes[0]!.corner).toEqual({ radius: expect.closeTo(30), kind: 'round' });
  const [before, after] = [rounded, cleaned].map((line) => curvesOf(lineCurves(line)));
  for (const curve of after!) {
    expect(Math.min(...before!.map((other) => nearestOnCurve(other, curvePoint(curve, 0.5)).distance))).toBeLessThan(0.01);
  }
});

it('leaves the line as wide as it was everywhere', async () => {
  const geometry = await loadGeometry();
  const wide: PathLine = { ...arch, widths: [{ at: 0, left: 0, right: 0 }, { at: 11, left: 1, right: 0.5 }, { at: 30.5, left: 0.2, right: 1 }, { at: 42, left: 0.6, right: 0.6 }] };
  const cleaned = cleanLine(geometry, wide, 0.2, all(wide));
  const [before, after] = [wide, cleaned].map((line) => createLineWidths(Array.from({ length: curveCount(line) }, (_, index) => linePart(evenCurve(line, index), index, index + 1)), line.widths!, false));
  for (const share of [0, 0.2, 0.35, 0.6, 0.85, 1]) {
    const [one, other] = [before!.sidesAt(share * before!.whole), after!.sidesAt(share * after!.whole)];
    expect(other.left).toBeCloseTo(one.left, 1);
    expect(other.right).toBeCloseTo(one.right, 1);
  }
});

it('begins with less than shows, also for small shapes, and grows evenly from there', () => {
  expect([toleranceOf(0, 1000), toleranceOf(100, 1000)]).toEqual([0.1, expect.closeTo(20)]);
  expect(toleranceOf(0, 24)).toBeCloseTo(0.012);
  expect(toleranceOf(60, 300)).toBeGreaterThan(toleranceOf(40, 300));
});

const all = ({ nodes }: PathLine) => new Set(nodes.keys());

function curvesOf({ start, curves }: ReturnType<typeof lineCurves>): Curve[] {
  return curves.map((curve, index): Curve => [index ? curves[index - 1]![2] : start, ...curve]);
}

/** How far two lines go apart, looked at from both. */
function farthest(a: PathLine, b: PathLine): number {
  const curves = (line: PathLine) => Array.from({ length: curveCount(line) }, (_, index) => curveOf(line, index));
  const off = (points: Point[], others: Curve[]) => Math.max(...points.map((point) => Math.min(...others.map((curve) => nearestOnCurve(curve, point).distance))));
  const points = (line: PathLine) => curves(line).flatMap((curve) => Array.from({ length: 12 }, (_, step) => curvePoint(curve, step / 12)));
  return Math.max(off(points(a), curves(b)), off(points(b), curves(a)));
}
