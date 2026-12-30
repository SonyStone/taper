import { curvePoint, nearestOnCurve, type Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { placedOutline, type Curves, type VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import {
  bendCurve, canRound, canSlide, cornerGrip, curveCount, curveOf, distanceBetween, evenCurve, insertNode, kindOf, moveNodes, openLine, openPath, pullHandle, removeNodes,
  reversed, setCorner, setKind, slideNode, throughPoint, type PathLine
} from './pathEdit';

const square: PathLine = { closed: true, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] };
const wave: PathLine = {
  closed: false,
  nodes: [
    { x: 0, y: 0, out: { x: 30, y: -40 } },
    { x: 100, y: 0, in: { x: 70, y: -40 }, out: { x: 130, y: 40 }, smooth: true },
    { x: 200, y: 0, in: { x: 170, y: 40 } }
  ]
};

it('opens the outlines of boxes as points, and gives back the ones that were not touched as they were', () => {
  const box = (geometry: VectorShape['geometry']): VectorShape => ({ id: 'a', geometry, matrix: [0.6, 0.8, -0.8, 0.6, 7, 9], fill: '#ff0000' });
  for (const [geometry, count, kind] of [
    [{ kind: 'rect', width: 40, height: 20 }, 4, 'sharp'],
    [{ kind: 'rect', width: 40, height: 20, radius: 5 }, 4, 'sharp'],
    [{ kind: 'rect', width: 40, height: 20, radius: 10 }, 4, 'sharp'],
    [{ kind: 'ellipse', width: 40, height: 20 }, 4, 'smooth']
  ] as const) {
    const shape = box(geometry);
    const path = openPath(shape)!;
    expect(path.lines).toHaveLength(1);
    const [line] = path.lines;
    expect(line!.nodes.map((_, index) => kindOf(line!, index))).toEqual(Array(count).fill(kind));
    const closed = path.close(path.lines);
    expect(closed).toMatchObject({ id: 'a', fill: '#ff0000', geometry: { kind: 'path' } });
    expect(offOutline(placedOutline(closed)[0]!, placedOutline(shape)[0]!)).toBeLessThan(1e-3);

    const reopened = openPath(closed)!;
    const moved = reopened.close([moveNodes(reopened.lines[0]!, new Set([0]), 3, 0)]);
    const nodes = (shape: VectorShape) => (shape.geometry.kind === 'path' ? shape.geometry.subpaths[0]!.nodes : []);
    expect(nodes(moved)[2]).toBe(nodes(closed)[2]);
    expect(nodes(moved)[0]).not.toEqual(nodes(closed)[0]);
  }
});

it('opens the line that text stands on for the pen only, which leaves it one line and the text as it is', () => {
  const line = { closed: false, nodes: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }], at: 0.5, flipped: true, lift: 2 };
  const text: VectorShape = {
    id: 'text', matrix: [2, 0, 0, 2, 100, 0], fill: '#ff0000',
    geometry: {
      kind: 'text', text: 'A', font: 'sans', size: 10, lineHeight: 1.2, align: 'left', width: 8, height: 12, outlines: [], letters: [], line,
      typeset: { baseline: 0.9, rise: 0.7, faces: [{ end: 1, postScript: 'Test' }] }
    }
  };
  expect(openPath(text)).toBeUndefined();
  const path = openLine(text)!;
  expect(path.lines).toEqual([{ closed: false, nodes: [{ x: 100, y: 0 }, { x: 120, y: 0 }, { x: 140, y: 0 }] }]);
  const { geometry } = path.close([{ closed: false, nodes: [{ x: 100, y: 0 }] }, moveNodes(path.lines[0]!, new Set([1]), 0, 8)]);
  expect(geometry).toEqual({ ...text.geometry, line: { ...line, nodes: [{ x: 0, y: 0 }, { x: 10, y: 4 }, { x: 20, y: 0 }] } });
  expect(openLine({ ...text, geometry: { ...text.geometry, line: undefined } as VectorShape['geometry'] })).toBeUndefined();
});

it('moves points with their handles, and keeps a curve that goes on from a straight line on it', () => {
  // Straight up to the middle point, a curve after it.
  const line: PathLine = {
    closed: false, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0, out: { x: 150, y: 0 }, smooth: true }, { x: 200, y: 100 }]
  };
  const moved = moveNodes(line, new Set([0]), 0, 100);
  expect(moved.nodes[1]!.out!.x).toBeCloseTo(100 + 50 * Math.SQRT1_2);
  expect(moved.nodes[1]!.out!.y).toBeCloseTo(-50 * Math.SQRT1_2);
  expect(moveNodes(wave, new Set([1]), 5, 6).nodes[1]).toEqual({ x: 105, y: 6, in: { x: 75, y: -34 }, out: { x: 135, y: 46 }, smooth: true });
});

it('turns the other handle of a smooth point along, and leaves that of a corner', () => {
  const smooth = pullHandle(wave, 1, 'out', { x: 100, y: 80 });
  expect(smooth.nodes[1]!.in!.x).toBeCloseTo(100);
  expect(smooth.nodes[1]!.in!.y).toBeCloseTo(-50);
  const corner = pullHandle(setKind(wave, 1, 'corner'), 1, 'out', { x: 100, y: 80 });
  expect(corner.nodes[1]!.in).toEqual({ x: 70, y: -40 });
});

it('finds where a handle goes on without a bend, from a handle and from a straight line', () => {
  expect(throughPoint(square, 1, 'out', { x: 150, y: 4 }, 5)).toEqual({ x: 150, y: 0 });
  expect(throughPoint(square, 1, 'out', { x: 150, y: 6 }, 5)).toBeUndefined();
  expect(throughPoint(square, 1, 'out', { x: 50, y: 0 }, 5)).toBeUndefined();
  expect(throughPoint(wave, 1, 'out', { x: 130, y: 41 }, 5)!.x).toBeCloseTo(130.48);
  expect(throughPoint(wave, 0, 'out', { x: 30, y: 0 }, 5)).toBeUndefined();
});

it('bends a line so that the held point follows, the nearer end giving way more', () => {
  const bent = bendCurve(square, 0, 0.3, 0, -20);
  expect(curvePoint(curveOf(bent, 0), 0.3)).toMatchObject({ x: expect.closeTo(30), y: expect.closeTo(-20) });
  const [near, far] = [bent.nodes[0]!.out!, bent.nodes[1]!.in!];
  expect(-near.y).toBeGreaterThan(-far.y);
  // The last curve of a closed line leads back to the first point.
  expect(curvePoint(curveOf(bendCurve(square, 3, 0.5, -10, 0), 3), 0.5)).toMatchObject({ x: expect.closeTo(-10), y: expect.closeTo(50) });
  // Through the smooth middle point the line still goes unbent.
  expect(canSlide(bendCurve(wave, 0, 0.8, 10, 25), 1)).toBe(true);
});

it('puts a point on the line and takes it away again without changing the line', () => {
  const added = insertNode(wave, 0, 0.4);
  expect(added.nodes).toHaveLength(4);
  expect(farthest(added, wave)).toBeLessThan(1e-3);
  expect(kindOf(added, 1)).toBe('smooth');
  const back = removeNodes(added, new Set([1]))!;
  expect(back.nodes).toHaveLength(3);
  // A curve of a hundred pixels comes back within a twentieth of one.
  expect(farthest(back, wave)).toBeLessThan(0.05);

  const side = insertNode(square, 3, 0.25);
  expect(side.nodes[4]).toEqual({ x: 0, y: 75 });
  expect(removeNodes(side, new Set([4]))).toEqual(square);
});

it('keeps the look of a line whose points are taken away', () => {
  const circle = openPath({ id: 'c', geometry: { kind: 'ellipse', width: 100, height: 100 }, matrix: [1, 0, 0, 1, 0, 0] })!.lines[0]!;
  // Two of the quarters as one curve: that is as near to half a circle as a cubic comes.
  const half = removeNodes(circle, new Set([0]))!;
  expect(half.nodes).toHaveLength(3);
  expect(farthest(half, circle)).toBeLessThan(1);
  // Joining the points on either side with a line would be 50 − 35 off.
  expect(removeNodes(square, new Set([1]))!.nodes).toEqual([square.nodes[0], square.nodes[2], square.nodes[3]]);
  expect(removeNodes(wave, new Set([2]))!.nodes).toEqual([wave.nodes[0], { x: 100, y: 0, in: { x: 70, y: -40 }, smooth: true }]);
  expect(removeNodes(wave, new Set([0, 1]))).toBeUndefined();
});

it('slides a point along the line, also over the ends of its curves, and an end to make the line shorter', () => {
  for (const to of [curvePoint(curveOf(wave, 0), 0.6), curvePoint(curveOf(wave, 1), 0.3)]) {
    const slid = slideNode(wave, 1, to);
    expect(slid.nodes).toHaveLength(3);
    expect(distanceBetween(slid.nodes[1]!, to)).toBeLessThan(0.01);
    expect(farthest(slid, wave)).toBeLessThan(4);
  }

  const short = slideNode(wave, 2, curvePoint(curveOf(wave, 1), 0.5));
  expect(short.nodes).toHaveLength(3);
  expect(short.nodes[2]).toMatchObject({ x: expect.closeTo(150, 1), y: expect.closeTo(30, 1) });
  expect(short.nodes[2]!.out).toBeUndefined();
  const late = slideNode(wave, 0, curvePoint(curveOf(wave, 0), 0.5));
  expect(late.nodes[0]).toMatchObject({ x: expect.closeTo(50, 1), y: expect.closeTo(-30, 1) });

  // Over the first point of a closed line, which stays the first.
  const circle = openPath({ id: 'c', geometry: { kind: 'ellipse', width: 100, height: 100 }, matrix: [1, 0, 0, 1, 0, 0] })!.lines[0]!;
  const to = { x: 50 + 50 * Math.cos(-0.5), y: 50 + 50 * Math.sin(-0.5) };
  const turned = slideNode(circle, 0, to);
  expect(distanceBetween(turned.nodes[0]!, to)).toBeLessThan(0.1);
  expect(turned.nodes.map((_, index) => distanceBetween(turned.nodes[index]!, circle.nodes[index]!) < 1e-9)).toEqual([false, true, true, true]);
  expect(farthest(turned, circle)).toBeLessThan(0.5);
  expect([canSlide(square, 0), canSlide(circle, 0), canSlide(wave, 0)]).toEqual([false, true, true]);
});

it('makes the corners of a square a circle, and corners of them again', () => {
  const round = [0, 1, 2, 3].reduce((line, index) => setKind(line, index, 'smooth'), square);
  for (let index = 0; index < curveCount(round); index++) {
    expect(distanceBetween(curvePoint(curveOf(round, index), 0.5), { x: 50, y: 50 })).toBeCloseTo(50 * Math.SQRT2, 1);
  }

  expect([0, 1, 2, 3].reduce((line, index) => setKind(line, index, 'sharp'), round)).toEqual(square);
  const corner = setKind(round, 0, 'corner');
  expect(kindOf(corner, 0)).toBe('corner');
  expect(corner.nodes[0]!.in).toEqual(round.nodes[0]!.in);
});

it('goes the other way round with the same outline', () => {
  const back = reversed(wave);
  expect(back.nodes[0]).toEqual({ x: 200, y: 0, out: { x: 170, y: 40 } });
  expect(farthest(back, wave)).toBeLessThan(1e-3);
  expect(reversed(back)).toEqual(wave);
});

it('rounds bends only, keeps that through other edits, and gives the grip of the round to pull', () => {
  expect([canRound(square, 0), canRound(wave, 1), canRound(wave, 0), canRound(setKind(wave, 1, 'corner'), 1)]).toEqual([true, false, false, false]);
  const round = setCorner(square, 1, { radius: 20 });
  expect(round.nodes[1]!.corner).toEqual({ radius: 20, kind: 'round' });
  expect(setCorner(round, 1, { kind: 'cut' }).nodes[1]!.corner).toEqual({ radius: 20, kind: 'cut' });
  expect(setCorner(round, 1, { radius: 0 })).toEqual(square);
  expect(moveNodes(round, new Set([1]), 5, 5).nodes[1]!.corner).toBeDefined();
  expect(reversed(round).nodes[2]!.corner).toBeDefined();
  expect(setKind(round, 1, 'smooth').nodes[1]!.corner).toBeUndefined();

  const grip = cornerGrip(round, 1, 5);
  expect(grip.point).toEqual({ x: expect.closeTo(80), y: expect.closeTo(20) });
  expect([grip.away * grip.growth, grip.size]).toEqual([expect.closeTo(20), expect.closeTo(20)]);
  // A plain corner has its grip a little inside.
  expect(cornerGrip(square, 1, 10)).toMatchObject({ point: { x: expect.closeTo(100 - 10 * Math.SQRT1_2), y: expect.closeTo(10 * Math.SQRT1_2) }, away: 0, size: 0, growth: expect.closeTo(Math.SQRT1_2) });
});

/** How far any point of `line` is from `other`. */
function farthest(line: PathLine, other: PathLine): number {
  const curves = (of: PathLine) => Array.from({ length: curveCount(of) }, (_, index) => evenCurve(of, index));
  const others = curves(other);
  const off = (point: Point) => Math.min(...others.map((curve) => nearestOnCurve(curve, point).distance));
  return Math.max(...curves(line).flatMap((curve) => Array.from({ length: 21 }, (_, step) => off(curvePoint(curve, step / 20)))));
}

/** How far any point of one outline is from the other, wherever each of them starts. */
function offOutline(a: Curves, b: Curves) {
  const curvesOf = ({ start, curves }: Curves) => curves.map((curve, index): Curve => [index ? curves[index - 1]![2] : start, ...curve]);
  const [first, second] = [curvesOf(a), curvesOf(b)];
  return Math.max(...first.flatMap((curve) => Array.from({ length: 11 }, (_, step) =>
    Math.min(...second.map((other) => nearestOnCurve(other, curvePoint(curve, step / 10)).distance)))));
}
