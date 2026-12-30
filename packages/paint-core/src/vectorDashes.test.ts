import { expect, it } from 'vitest';
import type { Curve } from './bezier';
import { dashesOf, dashSchema, maxDashes, type LineDash } from './vectorDashes';
import { shapeAt, strokeBand, type VectorShape } from './vectorShapes';
import { createLineWidths, linePart, type LinePart } from './vectorWidths';

const straight = (x0: number, y0: number, x1: number, y1: number): Curve => [{ x: x0, y: y0 }, { x: x0, y: y0 }, { x: x1, y: y1 }, { x: x1, y: y1 }];
const line = (...curves: Curve[]): LinePart[] => curves.map((curve, index) => linePart(curve, index, index + 1));
const bent = line(straight(0, 0, 10, 0), straight(10, 0, 10, 10));
const square = line(straight(0, 0, 10, 0), straight(10, 0, 10, 10), straight(10, 10, 0, 10), straight(0, 10, 0, 0));

/** The points that each dash goes through where the line does not turn. */
function dashes(parts: LinePart[], closed: boolean, dash: LineDash, width = 1) {
  return dashesOf({ parts, closed }, createLineWidths(parts, [], closed), dash, width).map(({ parts, closed }) => {
    const points = [parts[0]!.curve[0], ...parts.map(({ curve }) => curve[3])].map(({ x, y }) => `${+x.toFixed(2)},${+y.toFixed(2)}`);
    return `${points.join(' ')}${closed ? ' round' : ''}`;
  });
}

it('cuts a line into dashes as long as widths of it, around its bends and from anywhere in the pattern', () => {
  expect(dashes(bent, false, { pattern: [4, 4] })).toEqual(['0,0 4,0', '8,0 10,0 10,2', '10,6 10,10']);
  expect(dashes(bent, false, { pattern: [2, 2] }, 2)).toEqual(dashes(bent, false, { pattern: [4, 4] }));
  expect(dashes(bent, false, { pattern: [4, 4], offset: 6 })).toEqual(['2,0 6,0', '10,0 10,4', '10,8 10,10']);
  expect(dashes(bent, false, { pattern: [4, 4], offset: -2 })).toEqual(dashes(bent, false, { pattern: [4, 4], offset: 6 }));
  expect(dashes(bent, false, { pattern: [6, 2, 1, 2] })).toEqual(['0,0 6,0', '8,0 9,0', '10,1 10,7', '10,9 10,10']);
});

it('joins the dash that a closed line begins in with the one it ends in, and leaves one that goes all around closed', () => {
  expect(dashes(square, true, { pattern: [10, 10], offset: 5 })).toEqual(['0,5 0,0 5,0', '10,5 10,10 5,10']);
  expect(dashes(square, true, { pattern: [10, 5], offset: 5 })).toEqual(['0,0 5,0', '10,0 10,10', '5,10 0,10 0,5']);
  expect(dashes(square, true, { pattern: [40, 5] })).toEqual(['0,0 10,0 10,10 0,10 0,0 round']);
  // As rings of a chart have it: one dash and a gap beyond the end.
  expect(dashes(square, true, { pattern: [30, 40] })).toEqual(['0,0 10,0 10,10 0,10']);
});

it('gives a dot on a corner the direction of one side, however the lengths before it are rounded', () => {
  const third = 100 / 3;
  const ring = line(straight(0, 0, third, 0), straight(third, 0, third, third), straight(third, third, 0, third), straight(0, third, 0, 0));
  const dots = dashesOf({ parts: ring, closed: true }, createLineWidths(ring, [], true), { pattern: [0, third / 7] }, 1);
  expect(dots).toHaveLength(28);
  for (const { parts } of dots) {
    expect(parts.every(({ curve: [from, , , to] }) => Math.hypot(to.x - from.x, to.y - from.y) > 1e-6)).toBe(true);
  }
});

it('makes the pattern fit: a whole number of times around a closed line, and from end to end of an open one', () => {
  const lengths = (parts: LinePart[], closed: boolean, pattern: number[]) => {
    const along = createLineWidths(parts, [], closed);
    return dashesOf({ parts, closed }, along, { pattern, fits: true }, 1).map(({ parts }) => [parts[0]!.from, parts.at(-1)!.to].map((at) => +along.lengthAt(at).toFixed(3)));
  };
  expect(lengths(square, true, [3, 3])).toEqual(Array.from({ length: 7 }, (_, index) => [index * 40 / 7, (index + 0.5) * 40 / 7].map((value) => +value.toFixed(3))));
  expect(lengths(bent, false, [4, 4])).toEqual([[0, 4], [8, 12], [16, 20]]);
  expect(lengths(bent, false, [3, 3])).toEqual([0, 1, 2, 3].map((index) => [index * 120 / 21, (index * 6 + 3) * 20 / 21].map((value) => +value.toFixed(3))));
  expect(lengths(bent, false, [50, 5])).toEqual([[0, 20]]);
  // Dots are as short as they can be, one at either end of any line, and none twice where a closed one begins.
  expect(lengths(bent, false, [0, 2])).toEqual([[0, 0.001], ...Array.from({ length: 9 }, (_, index) => [2 * index + 2, +(2 * index + 2.001).toFixed(3)]), [19.999, 20]]);
  expect(lengths(line(straight(0, 0, 0.5, 0)), false, [0, 2])).toEqual([[0, 0.001], [0.499, 0.5]]);
  expect(lengths(square, true, [0, 2])).toHaveLength(20);
});

it('has dashes as long as each other on curves', () => {
  const ring: VectorShape = {
    id: 'ring', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'ellipse', width: 200, height: 200 }, stroke: { color: '#000000', width: 10, dash: { pattern: [1, 1], fits: true } }
  };
  const { band, stroked } = strokeBand(ring)!;
  expect(band).toEqual([]);
  expect(stroked).toHaveLength(31);
  for (const { start, curves } of stroked) {
    const end = curves.at(-1)![2];
    expect(Math.hypot(end.x - start.x, end.y - start.y)).toBeCloseTo(2 * 100 * Math.sin(Math.PI / 62), 1);
  }
});

it('keeps the widths of a line that changes on its way, and is under a press in its gaps too', () => {
  const wide: VectorShape = {
    id: 'wide', matrix: [1, 0, 0, 1, 0, 0], stroke: { color: '#000000', width: 10, cap: 'butt', dash: { pattern: [2, 2] } },
    geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0 }], widths: [{ at: 0, left: 1, right: 1 }, { at: 1, left: 3, right: 3 }] }] }
  };
  const { band, stroked } = strokeBand(wide)!;
  expect(stroked).toEqual([]);
  expect(band.filter((points) => points.length > 2).map((points) => [Math.min(...points.map(({ x }) => x)), Math.max(...points.map(({ x }) => x))].map(Math.round))).toEqual([[0, 20], [40, 60], [80, 100]]);
  const highest = band.map((points) => Math.max(...points.map(({ y }) => y)));
  expect(highest[0]).toBeLessThan(highest[1]!);
  expect(highest[2]).toBeCloseTo(15, 0);
  expect([shapeAt([wide], { x: 30, y: 5 }, 0)?.id, shapeAt([wide], { x: 30, y: 30 }, 0)]).toEqual(['wide', undefined]);
});

it('paints a line that would have more dashes than can be told apart without gaps, and refuses patterns without any', () => {
  expect(dashes(line(straight(0, 0, 4 * maxDashes, 0)), false, { pattern: [1, 1] })).toEqual([`0,0 ${4 * maxDashes},0`]);
  expect([[1], [1, 0], [0, 0], [1, 2, 3], [-1, 2], [0, 1], [1, 0, 0, 2]].map((pattern) => dashSchema.safeParse({ pattern }).success)).toEqual([false, false, false, false, false, true, true]);
});
