import { expect, it } from 'vitest';
import { curvePoint, nearestOnCurve, type Curve } from './bezier';
import type { Point } from './camera';
import { lineOutline } from './vectorLineOutline';
import type { Curves } from './vectorShapes';
import { linePart } from './vectorWidths';

const tolerance = 0.02;

it('covers what is within half the width of any curve, however tight that is', () => {
  const random = seeded(3);
  for (let round = 0; round < 60; round++) {
    const point = () => ({ x: random() * 100, y: random() * 100 });
    const [start, count] = [point(), 1 + (round % 3)];
    const curves: Curve[] = [];
    for (let index = 0, from = start; index < count; index++) {
      const to = point();
      // Some go straight, some bend sharply between each other, and some come back to where they began.
      curves.push(round % 5 === 4 ? [from, from, to, to] : [from, point(), point(), to]);
      from = to;
    }

    const closed = round % 4 === 3;
    if (closed) {
      const [from] = curves.at(-1)!.slice(3) as [Point];
      curves.push([from, from, start, start]);
    }

    const half = 1 + random() * 18;
    const contours = lineOutline(curves.map((curve, index) => linePart(curve, index, index + 1)), half, closed, {}, tolerance).map(flat);
    const wrong: string[] = [];
    for (let index = 0; index < 500; index++) {
      const at = { x: random() * 160 - 30, y: random() * 160 - 30 };
      const distance = Math.min(...curves.map((curve) => nearestOnCurve(curve, at).distance));
      if (Math.abs(distance - half) > 0.15 && (winding(contours, at) !== 0) !== distance < half) {
        wrong.push(`${round}: ${at.x} ${at.y}, ${distance} of ${half}`);
      }
    }

    expect(wrong).toEqual([]);
  }
});

it('has few points, and ends and bends as asked', () => {
  const outline = (points: readonly [number, number][], finish: Parameters<typeof lineOutline>[3], closed = false) => {
    const ends = (closed ? [...points, points[0]!] : points).map(([x, y]) => ({ x, y }));
    const [first] = lineOutline(ends.slice(1).map((end, index) => linePart([ends[index]!, ends[index]!, end, end], index, index + 1)), 5, closed, finish, tolerance);
    return first!.curves.map(([, , { x, y }]) => [Math.round(x) + 0, Math.round(y) + 0]);
  };
  expect(outline([[0, 0], [50, 0]], { cap: 'butt' })).toEqual([[50, -5], [50, 5], [0, 5], [0, -5]]);
  expect(outline([[0, 0], [50, 0]], { cap: 'square' })).toEqual([[50, -5], [55, -5], [55, 5], [50, 5], [0, 5], [-5, 5], [-5, -5], [0, -5]]);
  expect(outline([[0, 0], [50, 0]], {})).toEqual([[50, -5], [55, 0], [50, 5], [0, 5], [-5, 0], [0, -5]]);
  // The outer side of a bend comes to a point, or is cut; the inner one goes through the bend itself.
  expect(outline([[0, 0], [50, 0], [50, 40]], { cap: 'butt', join: 'miter' })).toEqual([[50, -5], [55, -5], [55, 0], [55, 40], [45, 40], [45, 0], [50, 0], [50, 5], [0, 5], [0, -5]]);
  expect(outline([[0, 0], [50, 0], [50, 40]], { cap: 'butt', join: 'bevel' })).toEqual([[50, -5], [55, 0], [55, 40], [45, 40], [45, 0], [50, 0], [50, 5], [0, 5], [0, -5]]);
  const arch: Curve = [{ x: 0, y: 0 }, { x: 0, y: -400 }, { x: 600, y: -400 }, { x: 600, y: 0 }];
  expect(lineOutline([linePart(arch, 0, 1)], 5, false, { cap: 'butt' }, tolerance)[0]!.curves.length).toBeLessThan(14);
});

function flat({ start, curves }: Curves): Point[] {
  let from = start;
  return curves.flatMap(([out, into, to]) => {
    const curve: Curve = [from, out, into, to];
    from = to;
    return Array.from({ length: 24 }, (_, step) => curvePoint(curve, step / 24));
  });
}

function winding(contours: readonly (readonly Point[])[], point: Point): number {
  let count = 0;
  for (const points of contours) {
    points.forEach((a, index) => {
      const b = points[(index + 1) % points.length]!;
      const side = (b.x - a.x) * (point.y - a.y) - (point.x - a.x) * (b.y - a.y);
      if (a.y <= point.y && b.y > point.y && side > 0) {
        count++;
      } else if (a.y > point.y && b.y <= point.y && side < 0) {
        count--;
      }
    });
  }

  return count;
}

function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}
