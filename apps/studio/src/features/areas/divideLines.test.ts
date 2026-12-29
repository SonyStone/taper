import type { Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { loadGeometry, type Contour } from '@taperpaint/geometry';
import { expect, it } from 'vitest';
import { divideLines, openAreas, type DividedLines, type DividingLine } from './divideLines';

type Place = [x: number, y: number];
/** A line through points; a side of six numbers is a curve with its two control points. */
function line(start: Place, ...sides: number[][]): DividingLine {
  let from: Point = { x: start[0], y: start[1] };
  const curves = sides.map((side): Curve => {
    const points = Array.from({ length: side.length / 2 }, (_, index) => ({ x: side[index * 2]!, y: side[index * 2 + 1]! }));
    const [out, into, to] = points.length === 3 ? points as [Point, Point, Point] : [from, points[0]!, points[0]!];
    const curve: Curve = [from, out, into, to];
    from = to;
    return curve;
  });
  return { curves, closed: from.x === start[0] && from.y === start[1] };
}

const box = (x: number, y: number, width: number, height = width) => line([x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]);
const circle = (x: number, y: number, r: number, k = r * 0.5523) => line(
  [x + r, y], [x + r, y + k, x + k, y + r, x, y + r], [x - k, y + r, x - r, y + k, x - r, y], [x - r, y - k, x - k, y - r, x, y - r], [x + k, y - r, x + r, y - k, x + r, y]
);

async function divide(lines: DividingLine[], gap = 0) {
  return openAreas(divideLines(lines, await loadGeometry(), gap));
}

const at = (areas: DividedLines, ...places: Place[]) => places.map(([x, y]) => areas.at({ x, y }));
const sizeOf = (contours: readonly Contour[]) => contours.reduce((sum, contour) => sum + signed(flat(contour)), 0);
const outline = (areas: DividedLines, ...places: Place[]) => areas.outline(new Set(at(areas, ...places) as number[]));

it('finds the areas between lines that cross, with outlines that are parts of them', async () => {
  // A hash of four lines closes one area; what hangs over leaves no point.
  const hash = await divide([line([0, 30], [100, 30]), line([0, 70], [100, 70]), line([30, 0], [30, 100]), line([70, 0], [70, 100])]);
  expect([hash.count, ...at(hash, [50, 50], [10, 50], [50, 10])]).toEqual([1, 0, undefined, undefined]);
  expect(outline(hash, [50, 50])).toMatchObject([{ curves: { length: 4 } }]);
  expect(sizeOf(outline(hash, [50, 50]))).toBeCloseTo(1600);

  const circles = await divide([circle(40, 40, 30), circle(70, 40, 30)]);
  expect([circles.count, new Set(at(circles, [20, 40], [55, 40], [90, 40])).size]).toEqual([3, 3]);
  // Two areas together have no line between them, and the curves of the circles are whole again.
  const [both, ...others] = outline(circles, [20, 40], [55, 40]);
  expect([others, both!.curves.length]).toEqual([[], 4]);
  expect(sizeOf([both!])).toBeCloseTo(Math.PI * 900, -1);
  expect([...circles.linesAround(circles.at({ x: 55, y: 40 })!)].sort()).toEqual([0, 1]);
});

it('leaves out what lies in an area without a line to its edge', async () => {
  const areas = await divide([box(0, 0, 100), box(20, 20, 20), circle(70, 70, 10), line([10, 90], [30, 90]), box(25, 25, 5)]);
  expect([areas.count, new Set(at(areas, [10, 10], [22, 22], [70, 70], [27, 27])).size]).toEqual([4, 4]);
  const around = outline(areas, [10, 10]);
  expect(around).toHaveLength(3);
  expect(sizeOf(around)).toBeCloseTo(10_000 - 400 - Math.PI * 100, -1);
  // With one of the holes it is whole there.
  expect(outline(areas, [10, 10], [70, 70])).toHaveLength(2);
  expect(areas.at(areas.inside(areas.at({ x: 10, y: 10 })!))).toBe(areas.at({ x: 10, y: 10 }));
});

it('takes lines that lie on each other, touch and end on each other as one', async () => {
  // Boxes side by side share a side, one of them only a part of it.
  const boxes = await divide([box(0, 0, 40), box(40, 10, 20), box(0, 0, 40)]);
  expect(boxes.count).toBe(2);
  expect(sizeOf(outline(boxes, [20, 20], [50, 20]))).toBeCloseTo(2000);
  // Lines that end on a side, a rounding short of it.
  const crossed = await divide([circle(50, 50, 40), line([10 + 1e-9, 50], [90 - 1e-9, 50]), line([50, 50 + 1e-9], [50, 90 - 1e-9])]);
  expect(crossed.count).toBe(3);
  // Curves that leave a corner the same way and part later.
  const leaves = await divide([line([0, 0], [50, 0, 100, 20, 100, 60]), line([0, 0], [50, 0, 60, 60, 100, 60]), line([0, 0], [80, 0, 100, -40, 100, 60])]);
  expect([leaves.count, new Set(at(leaves, [70, 25], [85, 5])).size]).toEqual([2, 2]);
  const loop = await divide([line([0, 0], [120, 100, -20, 100, 100, 0])]);
  expect([loop.count, outline(loop, [50, 65])[0]!.curves.length]).toEqual([1, 2]);
});

it('divides along a line that the same one goes past and comes back to in one point', async () => {
  const areas = await divide([line([75, 25], [75, 100], [100, 50, 0, 25, 100, 0], [100, 0, 50, 100, 75, 50])]);
  const point = { x: 72.4, y: 56.6 };
  const holding = Array.from({ length: areas.count }, (_, area) => area).filter((area) => winding(areas.outline(new Set([area])).map(flat), point));
  expect(holding).toEqual([areas.at(point)]);
});

it('closes gaps up to the size it is given, and none where lines cross already', async () => {
  const corner = [line([0, 0], [100, 0], [100, 100]), line([95, 100], [0, 100], [0, 8])];
  expect([(await divide(corner)).count, (await divide(corner, 6)).count, (await divide(corner, 9)).count]).toEqual([0, 0, 1]);
  // The ends join each other rather than what they are near to, and one that is alone the nearest line.
  expect(sizeOf(outline(await divide(corner, 9), [50, 50]))).toBeCloseTo(10_000, -1);
  const short = [box(0, 0, 100), line([50, 4], [50, 97])];
  expect([(await divide(short)).count, (await divide(short, 5)).count]).toEqual([1, 2]);
  // Tails over a corner do not get areas of their own.
  const tails = [line([-4, 0], [100, 0]), line([0, -4], [0, 100]), line([100, -4], [100, 100]), line([-4, 96], [104, 96])];
  expect((await divide(tails, 10)).count).toBe(1);
});

it('says for every point which outline holds it, whatever the lines are', async () => {
  const random = numbers(5);
  for (const step of [10, 25, 0.1]) {
    const number = () => Math.floor(random() * (100 / step + 1)) * step;
    for (let round = 0; round < 60; round++) {
      const lines = Array.from({ length: 1 + Math.floor(random() * 5) }, () => {
        const start: Place = [number(), number()];
        const sides = Array.from({ length: 1 + Math.floor(random() * 3) }, () => Array.from({ length: random() < 0.4 ? 2 : 6 }, number));
        return line(start, ...sides, ...(random() < 0.4 ? [start] : []));
      });
      const areas = await divide(lines);
      const all = Array.from({ length: areas.count }, (_, area) => areas.outline(new Set([area])).map(flat));
      const together = areas.outline(new Set(all.keys())).map(flat);
      for (let probe = 0; probe < 40; probe++) {
        const point = { x: random() * 100, y: random() * 100 };
        const inside = all.flatMap((contours, area) => (winding(contours, point) ? [area] : []));
        const found = areas.at(point);
        const covered = winding(together, point);
        const right = inside.length === (found === undefined ? 0 : 1) && inside[0] === found && covered === inside.length;
        // The straight sides that stand for curves say little of a point right beside one.
        expect({ step, lines, point, inside, found, covered, right: right || besides(lines, point) }).toMatchObject({ right: true });
      }
      // No area is there twice, or lost where another begins; the straight sides that stand for curves are others here.
      const sum = all.reduce((sum, contours) => sum + contours.reduce((sum, points) => sum + signed(points), 0), 0);
      expect(together.reduce((sum, points) => sum + signed(points), 0)).toBeCloseTo(sum, -1);
    }
  }
});

function besides(lines: readonly DividingLine[], point: Point): boolean {
  return lines.some(({ curves }) => curves.some((curve) => flatCurve(curve, 2048).some((other) => Math.hypot(other.x - point.x, other.y - point.y) < 0.2)));
}

function flat({ start, curves }: Contour): Point[] {
  let from = start;
  return curves.flatMap(([out, into, to]) => {
    const points = flatCurve([from, out, into, to]);
    from = to;
    return points;
  });
}

function flatCurve([a, b, c, d]: Curve, steps = 64): Point[] {
  return Array.from({ length: steps }, (_, step) => {
    const [t, s] = [step / steps, 1 - step / steps];
    const mix = (axis: 'x' | 'y') => s ** 3 * a[axis] + 3 * s * s * t * b[axis] + 3 * s * t * t * c[axis] + t ** 3 * d[axis];
    return { x: mix('x'), y: mix('y') };
  });
}

function signed(points: readonly Point[]): number {
  return points.reduce((sum, a, index) => sum + a.x * points[(index + 1) % points.length]!.y - points[(index + 1) % points.length]!.x * a.y, 0) / 2;
}

function winding(contours: readonly Point[][], point: Point): number {
  let count = 0;
  for (const points of contours) {
    points.forEach((a, index) => {
      const b = points[(index + 1) % points.length]!;
      if (a.y > point.y !== b.y > point.y && point.x < a.x + ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y)) {
        count += b.y > a.y ? 1 : -1;
      }
    });
  }

  return Math.abs(count);
}

/** Random numbers that are the same every time. */
function numbers(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}
