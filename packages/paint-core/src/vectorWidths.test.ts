import { expect, it } from 'vitest';
import { curvePoint, type Curve } from './bezier';
import type { Point } from './camera';
import { createLineWidths, lineBand, linePart, movedStops, type LinePart, type WidthStop } from './vectorWidths';

const straight = (x0: number, y0: number, x1: number, y1: number): Curve => [{ x: x0, y: y0 }, { x: x0, y: y0 }, { x: x1, y: y1 }, { x: x1, y: y1 }];
const parts = (...curves: Curve[]): LinePart[] => curves.map((curve, index) => linePart(curve, index, index + 1));
const stop = (at: number, left: number, right = left): WidthStop => ({ at, left, right });

it('goes evenly from one width to the next by the length of the line, never past either, and stays at its ends', () => {
  // The second side is four times as long as the first.
  const widths = createLineWidths(parts(straight(0, 0, 100, 0), straight(100, 0, 500, 0)), [stop(0.5, 0.2), stop(2, 1, 0.6)], false);
  expect(widths.whole).toBeCloseTo(500);
  expect([widths.sides(0), widths.sides(0.5), widths.sides(2)]).toEqual([
    { left: 0.2, right: 0.2 }, { left: expect.closeTo(0.2), right: expect.closeTo(0.2) }, { left: 1, right: 0.6 }
  ]);
  const along = Array.from({ length: 46 }, (_, index) => widths.sidesAt(50 + index * 10).left);
  expect(along.every((value, index) => !index || value >= along[index - 1]!)).toBe(true);
  expect(along[22]).toBeCloseTo(0.6, 1);
  expect(widths.placeAt(widths.lengthAt(1.3))).toBeCloseTo(1.3, 5);
  expect(createLineWidths(parts(straight(0, 0, 9, 0)), [], false).sides(0.3)).toEqual({ left: 1, right: 1 });
});

it('knows how long curves are to a thousandth of a pixel, however large', () => {
  const pull = (4 / 3) * (Math.SQRT2 - 1) * 1000;
  const arc: Curve = [{ x: 1000, y: 0 }, { x: 1000, y: pull }, { x: pull, y: 1000 }, { x: 0, y: 1000 }];
  const steps = 100_000;
  const points = Array.from({ length: steps + 1 }, (_, index) => curvePoint(arc, index / steps));
  const long = points.slice(1).reduce((sum, { x, y }, index) => sum + Math.hypot(x - points[index]!.x, y - points[index]!.y), 0);
  expect(createLineWidths(parts(arc), [], false).whole).toBeCloseTo(long, 3);
});

it('goes around a closed line over its first point', () => {
  const square = parts(straight(0, 0, 100, 0), straight(100, 0, 100, 100), straight(100, 100, 0, 100), straight(0, 100, 0, 0));
  const widths = createLineWidths(square, [stop(0.5, 1), stop(3.5, 0.5)], true);
  expect(widths.sides(0).left).toBeCloseTo(0.75, 1);
  expect(widths.sides(3.999).left).toBeCloseTo(widths.sides(0).left, 1);
});

it('covers what circles along the line do, through bends, tight curves and loops', () => {
  const loop: Curve = [{ x: 0, y: 0 }, { x: 160, y: 90 }, { x: -60, y: 90 }, { x: 100, y: 0 }];
  const curl: Curve[] = [
    [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 25, y: 20 }], [{ x: 25, y: 20 }, { x: 10, y: 20 }, { x: 10, y: 4 }, { x: 25, y: 4 }],
    [{ x: 25, y: 4 }, { x: 40, y: 4 }, { x: 60, y: 10 }, { x: 90, y: 10 }]
  ];
  for (const [curves, stops, half] of [
    [[straight(0, 0, 100, 0), straight(100, 0, 10, 40), straight(10, 40, 100, 80)], [stop(0, 0.2), stop(1.5, 1), stop(3, 0)], 14],
    [[loop], [stop(0, 1), stop(0.5, 0.3), stop(1, 1)], 16],
    [curl, [stop(0, 0.4), stop(1.5, 1), stop(3, 0.2)], 15]
  ] as [Curve[], WidthStop[], number][]) {
    const line = parts(...curves);
    const widths = createLineWidths(line, stops, false);
    const band = lineBand(line, widths, half, false);
    const circles = line.flatMap(({ curve, from }) => Array.from({ length: 201 }, (_, step) => ({ ...curvePoint(curve, step / 200), radius: widths.sides(from + step / 200).left * half })));
    let [inside, wrong] = [0, 0];
    for (let x = -30.3; x < 130; x += 3.1) {
      for (let y = -30.7; y < 130; y += 3.1) {
        // How deep in the line the point is; a line that gets thinner fast leaves its circles a little.
        const depth = Math.max(...circles.map(({ radius, ...center }) => radius - distance(center, { x, y })));
        if (Math.abs(depth) > 1) {
          inside += depth > 0 ? 1 : 0;
          wrong += (winding(band, { x, y }) !== 0) === depth > 0 ? 0 : 1;
        }
      }
    }

    expect(inside).toBeGreaterThan(50);
    expect(wrong).toBe(0);
  }
});

it('ends round where a wide line stops all at once', () => {
  const line = parts(straight(0, 0, 100, 0));
  const band = lineBand(line, createLineWidths(line, [stop(0, 1), stop(0.96, 1), stop(1, 0)], false), 20, false);
  // The round of the last place that is wide, which reaches over the end.
  expect([{ x: 108, y: 0 }, { x: 98, y: 18 }, { x: 106, y: 14 }, { x: 115, y: 14 }].map((point) => winding(band, point) !== 0)).toEqual([true, true, true, false]);
});

it('keeps the sides apart: left is up for a line to the right, and a closed one leaves its middle free', () => {
  const line = parts(straight(0, 0, 100, 0));
  const band = lineBand(line, createLineWidths(line, [stop(0, 1, 0)], false), 10, false, { cap: 'butt' });
  expect([{ x: 50, y: -5 }, { x: 50, y: 5 }, { x: -2, y: -5 }].map((point) => winding(band, point) !== 0)).toEqual([true, false, false]);
  const ring = parts(straight(0, 0, 100, 0), straight(100, 0, 100, 100), straight(100, 100, 0, 100), straight(0, 100, 0, 0));
  const around = lineBand(ring, createLineWidths(ring, [stop(0, 1), stop(2, 0.5)], true), 10, true);
  expect([{ x: 50, y: 50 }, { x: 50, y: 3 }, { x: 96, y: 96 }, { x: -6, y: -6 }].map((point) => winding(around, point) !== 0)).toEqual([false, true, true, true]);
});

it('keeps stops in order wherever they are moved to', () => {
  expect(movedStops([stop(0, 1), stop(1, 2), stop(2, 3)], ({ at }) => (at === 1 ? undefined : 2 - at))).toEqual([stop(0, 3), stop(2, 1)]);
  expect(movedStops([stop(0, 1), stop(1, 2)], () => 1)).toEqual([stop(1, 1)]);
});

function winding(contours: readonly Point[][], { x, y }: Point): number {
  return contours.reduce((sum, points) => sum + points.reduce((turns, a, index) => {
    const b = points[(index + 1) % points.length]!;
    const side = (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y);
    return a.y <= y && b.y > y && side > 0 ? turns + 1 : a.y > y && b.y <= y && side < 0 ? turns - 1 : turns;
  }, 0), 0);
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
