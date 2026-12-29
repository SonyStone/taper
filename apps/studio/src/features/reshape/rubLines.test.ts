import { curvePoint, nearestOnCurve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { alongCurve, createLineWidths, linePart } from '@taperpaint/core/vectorWidths';
import { expect, it } from 'vitest';
import { curveCount, evenCurve, openPath, type PathLine } from '../pen';
import { sampleLines } from './pushLines';
import { rubLines, type RubKind } from './rubLines';

const tolerance = 0.2;
const circle = openPath({ id: 'c', geometry: { kind: 'ellipse', width: 200, height: 200 }, matrix: [1, 0, 0, 1, 0, 0] })!.lines[0]!;
const square: PathLine = { closed: true, nodes: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }] };
const straight: PathLine = { closed: false, nodes: [{ x: 0, y: 0 }, { x: 300, y: 0 }] };

/** `line` rubbed through `points`. */
function rub(line: PathLine, kind: RubKind, points: readonly [number, number][], radius = 50): PathLine {
  const [first, ...rest] = points.map(([x, y]) => ({ x, y }));
  const work = rubLines(sampleLines([line], 2), kind, first!, radius, 2);
  rest.forEach((point) => work.to(point));
  // What shows during the drag goes the same way, but for what fits within the tolerance.
  const [shown, kept] = [work.result(tolerance, true)[0]!, work.result(tolerance)[0]!];
  const curves = Array.from({ length: curveCount(kept) }, (_, index) => evenCurve(kept, index));
  expect(Math.max(...pointsOf(shown).map((point) => Math.min(...curves.map((curve) => nearestOnCurve(curve, point).distance))))).toBeLessThan(3 * tolerance);
  return kept;
}

it('takes the shaking out of a line and leaves its ends', () => {
  const shaken: PathLine = { closed: false, nodes: Array.from({ length: 31 }, (_, index) => ({ x: index * 10, y: index % 30 ? (index % 2 ? 3 : -3) : 0 })) };
  const line = rub(shaken, 'smooth', [[0, 0], [300, 0], [0, 0], [300, 0]]);
  expect([line.nodes[0], line.nodes.at(-1)]).toEqual([expect.objectContaining({ x: 0, y: 0 }), expect.objectContaining({ x: 300, y: 0 })]);
  const middle = pointsOf(line).filter(({ x }) => x > 40 && x < 260);
  expect(Math.max(...middle.map(({ y }) => Math.abs(y)))).toBeLessThan(0.5);
  expect(line.nodes.length).toBeLessThan(16);
});

it('leaves a circle as large and round as it is', () => {
  const line = rub(circle, 'smooth', [[200, 100], [190, 145], [160, 180], [100, 200], [40, 180], [0, 100], [40, 20], [100, 0], [170, 30], [200, 100]]);
  const radii = pointsOf(line).map(({ x, y }) => Math.hypot(x - 100, y - 100));
  expect([Math.min(...radii), Math.max(...radii)]).toEqual([expect.closeTo(100, -0.3), expect.closeTo(100, -0.3)]);
  expect(line.nodes.length).toBeLessThan(16);
});

it('rounds a rubbed corner without a bend anywhere on it, and leaves the others', () => {
  const line = rub(square, 'smooth', Array.from({ length: 12 }, (_, index): [number, number] => (index % 2 ? [190, 10] : [200, 0])));
  const corners = line.nodes.filter(({ smooth }) => !smooth);
  expect(corners.map(({ x, y }) => [x, y]).sort()).toEqual([[0, 0], [0, 200], [200, 200]]);
  expect(Math.max(...pointsOf(line).map(({ x, y }) => x - y))).toBeLessThan(191);
  for (let index = 0; index < curveCount(line); index++) {
    if (line.nodes[(index + 1) % line.nodes.length]!.smooth) {
      const [end, start] = [alongCurve(evenCurve(line, index), 1), alongCurve(evenCurve(line, (index + 1) % curveCount(line)), 0)];
      expect(end.x * start.x + end.y * start.y).toBeGreaterThan(0.999);
    }
  }
});

it('makes a line wider where it is rubbed, and thinner without an end', () => {
  const way: [number, number][] = [[150, 0], [150, 20], [150, 0], [150, 20], [150, 0]];
  const wide = rub(straight, 'widen', way);
  expect(sidesAt(wide, 150).left).toBeGreaterThan(1.3);
  expect(sidesAt(wide, 150).left).toBeCloseTo(sidesAt(wide, 150).right);
  expect([sidesAt(wide, 80).left, sidesAt(wide, 220).left]).toEqual([1, 1]);
  expect(wide.widths!.length).toBeLessThan(14);
  expect(wide.nodes).toBe(straight.nodes);
  const thin = rub(straight, 'thin', Array.from({ length: 30 }, (_, index): [number, number] => [150, index % 2 ? 20 : 0]));
  expect(sidesAt(thin, 150).left).toBeGreaterThan(0);
  expect(sidesAt(thin, 150).left).toBeLessThan(0.1);
});

it('rubs as much slowly as fast, and goes on over the start of a closed line', () => {
  const slow = rub(straight, 'widen', Array.from({ length: 101 }, (_, index): [number, number] => [index * 3, 0]));
  const fast = rub(straight, 'widen', [[0, 0], [300, 0]]);
  expect(sidesAt(slow, 150).left).toBeCloseTo(sidesAt(fast, 150).left, 1);
  const around = rub(square, 'widen', [[-10, 0], [10, 0]]);
  const widths = createLineWidths(Array.from({ length: 4 }, (_, index) => linePart(evenCurve(around, index), index, index + 1)), around.widths!, true);
  expect(widths.sidesAt(0).left).toBeCloseTo(widths.sidesAt(799.9).left, 1);
  expect(widths.sidesAt(0).left).toBeGreaterThan(1.2);
  expect(widths.sidesAt(400).left).toBeCloseTo(1);
});

it('changes nothing it does not reach', () => {
  for (const kind of ['smooth', 'widen', 'thin'] as const) {
    expect(rub(square, kind, [[100, 100], [110, 100]])).toBe(square);
  }

  const line = rub(square, 'smooth', [[200, 0], [195, 5]]);
  expect(line.nodes.map(({ x, y }) => [x, y])).toEqual(expect.arrayContaining([[0, 0], [0, 200], [200, 200]]));
  const beside = Array.from({ length: curveCount(line) }, (_, index) => nearestOnCurve(evenCurve(line, index), { x: 60, y: 0 }).distance);
  expect(Math.min(...beside)).toBeLessThan(tolerance);
});

function pointsOf(line: PathLine): Point[] {
  return Array.from({ length: curveCount(line) }, (_, index) => Array.from({ length: 20 }, (_, step) => curvePoint(evenCurve(line, index), step / 20))).flat();
}

function sidesAt(line: PathLine, length: number) {
  return createLineWidths([linePart(evenCurve(line, 0), 0, 1)], line.widths ?? [], false).sidesAt(length);
}
