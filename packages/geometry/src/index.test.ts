import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { manifest } from '../scripts/build-wasm.mjs';
import { loadGeometry, loadTracer, type Combination, type Contour, type Curve, type Point, type TracedShape } from './index';

const covers: Record<Combination, (a: boolean, b: boolean) => boolean> = {
  unite: (a, b) => a || b, subtract: (a, b) => a && !b, intersect: (a, b) => a && b, exclude: (a, b) => a !== b
};
const ways = Object.keys(covers) as Combination[];

/** A closed line through points; a side of six numbers is a curve with its two control points. */
function line([x, y]: [number, number], ...sides: number[][]): Contour {
  let from: Point = { x: x!, y: y! };
  return {
    start: from, curves: sides.map((side) => {
      const points = Array.from({ length: side.length / 2 }, (_, index) => ({ x: side[index * 2]!, y: side[index * 2 + 1]! }));
      const [out, into, to] = points.length === 3 ? points as [Point, Point, Point] : [from, points[0]!, points[0]!];
      from = to;
      return [out, into, to] as const;
    })
  };
}

const box = (x: number, y: number, width: number, height = width) =>
  line([x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]);
const circle = (x: number, y: number, r: number, k = r * 0.5523) => line(
  [x + r, y], [x + r, y + k, x + k, y + r, x, y + r], [x - k, y + r, x - r, y + k, x - r, y], [x - r, y - k, x - k, y - r, x, y - r], [x + k, y - r, x + r, y - k, x + r, y]
);

const cases: [string, Contour[], Contour[]][] = [
  ['boxes side by side', [box(0, 0, 40)], [box(40, 0, 40)]],
  ['a box in a box', [box(0, 0, 60)], [box(20, 20, 20)]],
  ['round shapes', [circle(40, 40, 30)], [circle(60, 50, 30), box(10, 10, 20)]],
  ['a shape and itself', [circle(40, 40, 30), box(0, 0, 20)], [circle(40, 40, 30), box(0, 0, 20)]],
  ['a line there and back', [line([50, 50], [80, 0], [50, 50])], [box(20, 20, 40)]],
  // linesweeper 0.5.0 moves the control points of the first curve while it looks for crossings.
  ['a curve whose control point lies below its ends', [line([40, 70], [100, 30, 30, 80, 60, 10], [40, 70])], [line([100, 90], [30, 100], [100, 90])]],
  ['a curve cut at both ends of its loop', [line([50, 50], [80, 0], [50, 50])], [line([60, 50], [60, 40], [10, 80, 0, 10, 60, 50])]],
  ['a curve that comes through its own end', [line([40, 60], [80, 20, 60, 60, 40, 0], [0, 100, 80, 40, 40, 60])], [line([80, 80], [0, 40], [0, 80], [80, 60, 80, 0, 80, 80])]],
  // linesweeper 0.5.0 goes from top to bottom through these and puts a crossing far off its curve.
  ['a curve that ends almost level', [line([80, 0], [60, 40, 80, 40, 40, 40], [40, 0, 0, 40, 80, 100], [80, 60, 20, 80, 80, 80], [80, 0])], [line([100, 20], [0, 0, 100, 80, 0, 0], [20, 0], [40, 80], [100, 20])]],
  // These are easy to fill wrongly, or to look at for ever.
  ['a curve that touches a corner', [line([30, 30], [50, 40, 70, 30, 80, 80], [30, 30])], [line([80, 30], [30, 30], [80, 30, 30, 30, 100, 90], [0, 60, 30, 60, 100, 100], [80, 30])]],
  ['curves that share both ends', [line([0, 0], [30, 100, 0, 0, 0, 30], [0, 0])], [line([0, 0], [0, 30], [0, 0, 0, 100, 30, 0], [0, 0])]]
];

it.each(cases)('combines %s', async (_, a, b) => {
  const { combine } = await loadGeometry();
  for (const how of ways) {
    expect(wrong([a, b], how, combine([a, b], how)), how).toEqual([]);
  }
});

it('combines outlines of all kinds that cross, touch and lie on each other', async () => {
  const { combine } = await loadGeometry();
  const random = numbers(7);
  // On so coarse a grid many points and sides are the same.
  for (const step of [10, 25, 100 / 3, 0.1]) {
    const number = () => Math.floor(random() * (100 / step + 1)) * step;
    const outline = (): Contour => {
      const start: [number, number] = [number(), number()];
      const sides = Array.from({ length: 1 + Math.floor(random() * 3) }, () => Array.from({ length: random() < 0.3 ? 2 : 6 }, number));
      return line(start, ...sides, random() < 0.4 ? start : [number(), number(), number(), number(), ...start]);
    };
    for (let round = 0; round < 100; round++) {
      const a = [outline()];
      const b = random() < 0.2 ? a : [outline(), ...(random() < 0.3 ? [outline()] : [])];
      for (const how of ways) {
        expect(wrong([a, b], how, combine([a, b], how), random), JSON.stringify([how, a, b])).toEqual([]);
      }
    }
  }
});

it('has no points but those of the outlines and their crossings', async () => {
  const { combine } = await loadGeometry();
  const count = (contours: Contour[]) => contours.map(({ curves }) => curves.length);
  const [one, other] = [circle(40, 40, 30), circle(70, 40, 30)];
  // Where the circles meet two points come in; one of each lies inside the other circle.
  expect(count(combine([[one], [other]], 'unite'))).toEqual([8]);
  expect(count(combine([[one], [other]], 'intersect'))).toEqual([4]);
  expect(turned(combine([[one], [one]], 'unite'))).toEqual(turned([one]));
  expect(combine([[one], [one]], 'subtract')).toEqual([]);
  // The line through the first shape turns up and down again, and its sides are whole all the same.
  const wave = line([0, 50], [30, 0, 60, 100, 90, 50], [90, 120], [0, 120], [0, 50]);
  expect(turned(combine([[wave], [box(10, 90, 20)]], 'unite'))).toEqual(turned([wave]));
  // Sides that go on in one line are one, however many boxes they are of.
  expect(turned(combine([0, 20, 40, 60].map((x) => [box(x, 0, 20)]), 'unite'))).toEqual(turned([box(0, 0, 80, 20)]));
  // Curves of the one lie on parts of those of the other, whose points stay.
  const [quarter] = one.curves;
  const half = halved([one.start, ...quarter!]);
  expect(count(combine([[one], [{ start: one.start, curves: [...half, [half[1][2], one.start, one.start]] }]], 'unite'))).toEqual([5]);
});

it('takes parts of the curves as they are, and points without a change', async () => {
  const { combine } = await loadGeometry();
  const odd = circle(1234.5678, -987.654321, 0.1 + 0.2);
  expect(turned(combine([[odd], [box(5000, 5000, 1)]], 'unite'))).toContainEqual(turned([odd])[0]);
  // A curve that is cut in half has the control points of its first half.
  const arch = line([0, 0], [0, 40, 80, 40, 80, 0], [0, 0]);
  const [left] = combine([[arch], [box(40, -10, 100)]], 'subtract');
  const [first] = halved([arch.start, ...arch.curves[0]!]);
  // The area lies on the right of the outline, so this one runs the other way than it was drawn.
  expect(left!.curves).toContainEqual([first[1], first[0], arch.start].map(({ x, y }) => ({ x: expect.closeTo(x, 9), y: expect.closeTo(y, 9) })));
});

it('works the same at every size and place', async () => {
  const { combine } = await loadGeometry();
  const at = (contour: Contour, scale: number, off: number): Contour => {
    const place = ({ x, y }: Point) => ({ x: x * scale + off, y: y * scale - off });
    return { start: place(contour.start), curves: contour.curves.map(([a, b, c]) => [place(a), place(b), place(c)] as const) };
  };
  const shapes = [circle(40, 40, 30), line([10, 50], [100, 0, 0, 100, 90, 30], [70, 90], [10, 50])];
  const count = (scale: number, off: number) => ways.map((how) => combine(shapes.map((shape) => [at(shape, scale, off)]), how).map(({ curves }) => curves.length));
  for (const [scale, off] of [[1e-6, 0], [1e6, 0], [1, 1e6], [0.01, 5000]] as const) {
    expect(count(scale, off)).toEqual(count(1, 0));
  }
});

it('fills by the even-odd rule, where any number of areas may lie over each other', async () => {
  const { combine } = await loadGeometry();
  const [out, ...others] = combine([[box(0, 0, 90), box(10, 10, 70), box(20, 20, 50)]], 'unite', 'evenodd');
  expect(others).toHaveLength(2);
  expect([15, 5, 25].map((at) => winding([out!, ...others], { x: at, y: at }) !== 0)).toEqual([false, true, true]);
  // Three boxes in a row, each over the next.
  const row = [0, 30, 60].map((x) => [box(x, 0, 40)]);
  const covered = (how: Combination) => [5, 35, 45, 65, 95].map((x) => winding(combine(row, how), { x, y: 20 }) !== 0);
  expect(covered('unite')).toEqual([true, true, true, true, true]);
  expect(covered('subtract')).toEqual([true, false, false, false, false]);
  expect(covered('exclude')).toEqual([true, false, true, false, true]);
  expect(combine(row, 'intersect')).toEqual([]);
  expect(combine([], 'unite')).toEqual([]);
});

it('moves outlines outwards and inwards, with round corners or pointed ones', async () => {
  const { offset } = await loadGeometry();
  const by = (distance: number, pointed = false) => ({ distance, pointed, tolerance: 0.01 });
  const corners = (contours: Contour[]) => contours.map(({ curves }) => curves.map(([, , { x, y }]) => `${x.toFixed(6)} ${y.toFixed(6)}`).sort());
  expect(corners(offset({ areas: [box(0, 0, 40)], ...by(10, true) }))).toEqual(corners([box(-10, -10, 60)]));
  expect(offset({ areas: [box(0, 0, 40)], ...by(10) })[0]!.curves).toHaveLength(8);
  expect(corners(offset({ areas: [box(0, 0, 40)], ...by(-10) }))).toEqual(corners([box(10, 10, 20)]));
  // A corner that would stand out too far is round all the same.
  const [spike] = offset({ areas: [line([0, 0], [100, 5], [0, 10], [0, 0])], ...by(10, true) });
  expect(Math.max(...spike!.curves.map(([, , { x }]) => x))).toBeCloseTo(110, 1);
  // What is no larger than the distance goes, a hole as well as an area, and areas grow into one.
  expect(offset({ areas: [box(0, 0, 40)], ...by(-20) })).toEqual([]);
  const ring = [circle(50, 50, 40), backwards(circle(50, 50, 9))];
  expect(offset({ areas: ring, ...by(8) })).toHaveLength(2);
  expect(offset({ areas: ring, ...by(10) })).toHaveLength(1);
  expect(offset({ areas: [box(0, 0, 40), box(50, 0, 40)], ...by(4) })).toHaveLength(2);
  expect(offset({ areas: [box(0, 0, 40), box(50, 0, 40)], ...by(6) })).toHaveLength(1);
  // A circle stays one of four curves.
  expect(offset({ areas: [circle(50, 50, 40)], ...by(20) })[0]!.curves).toHaveLength(4);
  expect(offset({ areas: [], ...by(10) })).toEqual([]);
});

const folded: [string, Contour][] = [
  ['a curve with a cusp', line([10, 60], [90, 20, 10, 20, 90, 60], [10, 60])],
  ['a curl too small to see', line([90, 80], [20, 80], [60, 40], [59.99, 39.99, 60.002, 40.001, 59.995, 39.996], [90, 80])],
  ['a hair', line([10, 10], [90, 60], [10.001, 10.002], [10, 90], [10, 10])],
  ['a tight bend', line([10, 10], [90, 40, 90, 42, 10, 70], [10, 10])]
];

it.each(folded)('goes round %s at any distance', async (_, contour) => {
  const { combine, offset } = await loadGeometry();
  const area = combine([[contour]], 'unite');
  for (const distance of [-12, -3, 2, 9, 40]) {
    expect(misplaced(area, distance, offset({ areas: [contour], distance, tolerance: 0.01 })), String(distance)).toEqual([]);
  }
});

it('gets an outline that linesweeper breaks off at from another side', async () => {
  const { offset } = await loadGeometry();
  const contour = line([60, 40], [40, 40, 60, 80, 60, 20], [0, 40, 80, 100, 0, 0], [60, 40]);
  const [round, pointed] = [false, true].map((pointed) => offset({ areas: [contour], distance: 10, tolerance: 0.01, pointed }));
  // The corners are all that it has more.
  const random = numbers(9);
  const points = Array.from({ length: 400 }, () => ({ x: random() * 160 - 30, y: random() * 160 - 30 }));
  const [less, more] = [round!, pointed!].map((contours) => points.filter((point) => winding(contours, point)));
  expect(more!.length).toBeGreaterThan(less!.length);
  expect(less!.filter((point) => !more!.includes(point) && !nearOutline(pointed!, point))).toEqual([]);
});

it('covers what lies within a distance of outlines of all kinds', async () => {
  const { combine, offset } = await loadGeometry();
  const random = numbers(21);
  const number = () => Math.floor(random() * 11) * 10;
  for (let round = 0; round < 150; round++) {
    const contours = Array.from({ length: 1 + Math.floor(random() * 2) }, () => {
      const start: [number, number] = [number(), number()];
      return line(start, ...Array.from({ length: 1 + Math.floor(random() * 4) }, () => Array.from({ length: random() < 0.4 ? 2 : 6 }, number)), start);
    });
    const area = combine([combine([contours], 'unite')], 'unite');
    for (const distance of [-15, -4, 3, 25]) {
      expect(misplaced(area, distance, offset({ areas: contours, distance, tolerance: 0.01 }), random), JSON.stringify([distance, contours])).toEqual([]);
    }
  }
});

it('runs beside open lines, around them, and stops where the line itself is nearer', async () => {
  const { beside, offset } = await loadGeometry();
  const by = (distance: number, pointed = false) => ({ distance, pointed, tolerance: 0.01 });
  const angle = line([0, 0], [100, 0], [100, 100]);
  const ends = (lines: Contour[]) => lines.map(({ start, curves }) => [start, ...curves.map(([, , end]) => end)].map(({ x, y }) => [Math.round(x), Math.round(y)]));
  // The left of a line that runs to the right lies above it.
  expect(ends(beside(angle, by(10, true)))).toEqual([[[0, -10], [110, -10], [110, 100]]]);
  expect(ends(beside(angle, by(10)))).toEqual([[[0, -10], [100, -10], [110, 0], [110, 100]]]);
  expect(ends(beside(angle, by(-10)))).toEqual([[[0, 10], [90, 10], [90, 100]]]);
  // Into a dent as wide as this the line has no way.
  const dent = line([0, 0], [50, 0], [50, 40], [60, 40], [60, 0], [110, 0]);
  expect(ends(beside(dent, by(10)))).toEqual([[[0, -10], [50, -10], [55, -9], [60, -10], [110, -10]]]);
  expect(beside(line([0, 0], [0, 0]), by(10))).toEqual([]);
  const [around, ...others] = offset({ lines: [line([0, 0], [100, 0])], ...by(10) });
  expect(others).toEqual([]);
  expect([[-9, 0], [50, 9], [109, 0]].map(([x, y]) => winding([around!], { x: x!, y: y! }) !== 0)).toEqual([true, true, true]);
  expect([[-11, 0], [50, 11], [-9, 9]].map(([x, y]) => winding([around!], { x: x!, y: y! }))).toEqual([0, 0, 0]);
});

it('leaves points out of a line that shakes, and none that has to stay', async () => {
  const { thin } = await loadGeometry();
  const random = numbers(11);
  // A wave drawn with 2000 points, each a little off.
  const points = Array.from({ length: 2000 }, (_, index) => ({ x: index / 2, y: 200 * Math.sin(index / 200) + (random() - 0.5) * 0.3 }));
  const wave: Contour = { start: points[0]!, curves: points.slice(1).map((to, index) => [points[index]!, to, to]) };
  const free = points.map(() => false);
  const stays = thin(wave, false, free, 0.5);
  expect(stays.length).toBeLessThan(20);
  expect([stays[0]!.index, stays.at(-1)]).toEqual([0, { index: 1999, soft: false, leads: 'same' }]);
  // However far it may go off, a bend is no corner because the line shakes on it.
  for (const [tolerance, most] of [[2, 12], [10, 8]] as const) {
    expect(thin(wave, false, free, tolerance).length).toBeLessThanOrEqual(most);
  }

  expect(thin(wave, false, free.map((_, index) => index === 700), 0.5).map(({ index }) => index)).toContain(700);
  // Without a corner to begin at, a ring keeps two points at least.
  const { start, curves } = circle(0, 0, 50);
  expect(thin({ start, curves }, true, [false, false, false, false], 1000)).toHaveLength(2);
  expect(thin({ start, curves }, true, [false, false, false, false], 0.001)).toHaveLength(4);
});

it('refuses points that are no numbers, and works on after that', async () => {
  const { combine, crossings } = await loadGeometry();
  expect(() => combine([[box(0, 0, NaN)]], 'unite')).toThrow('not a finite number');
  expect(() => crossings([side([0, 0, Infinity, 0])])).toThrow('not a finite number');
  expect(turned(combine([[box(0, 0, 10)]], 'unite'))).toEqual(turned([box(0, 0, 10)]));
});

/** A curve of two points or of four. */
function side(values: number[]): Curve {
  const points = Array.from({ length: values.length / 2 }, (_, index) => ({ x: values[index * 2]!, y: values[index * 2 + 1]! }));
  return points.length === 4 ? points as unknown as Curve : [points[0]!, mix(points[0]!, points[1]!, 1 / 3), mix(points[0]!, points[1]!, 2 / 3), points[1]!];
}

it('finds where curves cross, touch, and cross themselves', async () => {
  const { crossings, crossingsWith } = await loadGeometry();
  expect(crossings([side([0, 0, 100, 100]), side([0, 100, 100, 0]), side([0, 200, 100, 200])]))
    .toEqual([{ one: 0, at: expect.closeTo(0.5), other: 1, there: expect.closeTo(0.5) }]);
  // A loop is met by itself in one point, at two places; a drop only ends where it starts.
  expect(crossings([side([0, 0, 200, 100, -100, 100, 100, 0])])).toEqual([{ one: 0, at: expect.closeTo(0.113, 2), other: 0, there: expect.closeTo(0.887, 2) }]);
  expect(crossings([side([0, 0, 100, 100, -100, 100, 0, 0])])).toEqual([]);
  // The arch reaches up to the line and does not cross it.
  const [touch, ...more] = crossings([side([0, 0, 0, 40, 80, 40, 80, 0]), side([0, 30, 100, 30])]);
  expect(more).toEqual([]);
  expect(touch).toEqual({ one: 0, at: expect.closeTo(0.5, 2), other: 1, there: expect.closeTo(0.4, 2) });
  // A curve goes past its own end on a line and back to it, and meets the line there both times, whichever is named first.
  const [upright, hook] = [side([75, 25, 75, 25, 75, 100, 75, 100]), side([100, 0, 100, 0, 50, 100, 75, 50])];
  const twice = [expect.closeTo(0.558, 3), 1];
  expect(crossings([upright, hook]).map(({ there }) => there).sort()).toEqual(twice);
  expect(crossings([hook, upright]).map(({ at }) => at).sort()).toEqual(twice);
  // The loop from above that ends where it crosses itself.
  const loop = side([0, 0, 200, 100, -100, 100, 100, 0]);
  const [{ there: end } = { there: NaN }] = crossings([loop]);
  const [a, b, c] = [mix(loop[0], loop[1], end), mix(loop[1], loop[2], end), mix(loop[2], loop[3], end)];
  const [d, e] = [mix(a, b, end), mix(b, c, end)];
  expect(crossings([[loop[0], a, d, mix(d, e, end)]])).toEqual([{ one: 0, at: expect.closeTo(0.127, 3), other: 0, there: expect.closeTo(1, 6) }]);
  expect(crossingsWith(side([0, 10, 100, 10]), [side([0, 0, 100, 0]), side([20, 0, 20, 100])])).toEqual([{ one: 0, at: expect.closeTo(0.2), other: 1, there: expect.closeTo(0.1) }]);
});

it('finds every place where short straight lines for the curves cross at an angle, on both of them', async () => {
  const { crossings } = await loadGeometry();
  const random = numbers(5);
  for (let round = 0; round < 300; round++) {
    const [one, other] = [0, 1].map(() => side(Array.from({ length: 8 }, () => Math.floor(random() * 101)))) as [Curve, Curve];
    const found = crossings([one, other]).filter((crossing) => crossing.one !== crossing.other).map(({ at, there }) => [point(one, at), point(other, there)] as const);
    found.forEach(([a, b]) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(1e-6));
    const [lines, others] = [one, other].map((curve) => flat([{ start: curve[0], curves: [[curve[1], curve[2], curve[3]]] }])) as [[Point, Point][], [Point, Point][]];
    for (const [a, b] of lines) {
      for (const [c, d] of others) {
        const [u, v, w] = [minus(b, a), minus(d, c), minus(c, a)];
        const turn = cross(u, v);
        const [share, there] = [cross(w, v) / turn, cross(w, u) / turn];
        if (Math.abs(turn) > 0.2 * Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y) && share > 0 && share < 1 && there > 0 && there < 1) {
          const at = mix(a, b, share);
          expect(found.some(([near]) => Math.hypot(near.x - at.x, near.y - at.y) < 0.2), JSON.stringify([one, other])).toBe(true);
        }
      }
    }
  }
});

it('meets curves that follow each other exactly where they join, and those that lie on each other at both ends of that', async () => {
  const { crossings } = await loadGeometry();
  // Without a bend at the join, which a line and a curve reach along the same way.
  expect(crossings([side([0, 0, 50, 0]), side([50, 0, 70, 0, 90, 20, 90, 40])])).toEqual([{ one: 0, at: 1, other: 1, there: 0 }]);
  const curve = side([0, 0, 30, 80, 60, -40, 100, 50]);
  const [first] = halved(curve);
  expect(crossings([curve, [curve[0], ...first]])).toEqual([{ one: 0, at: 0, other: 1, there: 0 }, { one: 0, at: expect.closeTo(0.5), other: 1, there: 1 }]);
  expect(crossings([side([0, 0, 100, 0]), side([20, 0, 60, 0])]).map(({ at, there }) => [Math.round(at * 10), there])).toEqual([[2, 0], [6, 1]]);
});

it('makes areas of a picture that lie on each other without gaps, in its own colors', async () => {
  // A dark ring on red, in a picture whose right part is empty and whose lower left one is half see-through.
  const { pixels, width, height } = picture(120, 80, (x, y) => {
    const away = Math.hypot(x - 40, y - 40);
    return x > 90 ? [0, 0, 0, 0] : away < 20 && away > 12 ? [20, 30, 40, 255] : x < 15 && y > 60 ? [0, 0, 100, 128] : [200, 40, 40, 255];
  });
  const { areas } = await loadTracer(pixels, width, height);
  const found = areas(200);
  expect(found.map(({ color }) => color)).toEqual(['#c82828', '#141e28', '#c82828', '#000064']);
  expect(found.map(({ opacity }) => Math.round(opacity * 100))).toEqual([100, 100, 100, 50]);
  // The ground goes on under the ring, and that under what it holds: neither has a hole.
  expect(found.map(({ lines }) => lines.length)).toEqual([1, 1, 1, 1]);
  const top = (x: number, y: number) => found.findLastIndex(({ lines }) => winding(lines, { x, y }) !== 0);
  expect([[60, 10], [40, 24], [40, 40], [5, 70], [110, 40]].map(([x, y]) => top(x!, y!))).toEqual([0, 1, 2, 3, -1]);
  // Every place of the painted part has a color.
  const random = numbers(5);
  expect(Array.from({ length: 300 }, () => top(1 + random() * 88, 1 + random() * 78)).filter((index) => index < 0)).toEqual([]);
});

it('makes no areas of soft edges, but of thin lines', async () => {
  // A disc whose edge is as smooth as a pen's, on another color and on nothing, and a line two pixels wide.
  const inside = (x: number, y: number) => {
    const parts = [0.125, 0.375, 0.625, 0.875].flatMap((dx) => [0.125, 0.375, 0.625, 0.875].map((dy) => Math.hypot(x - 0.5 + dx - 50.3, y - 0.5 + dy - 40.6) < 30));
    return parts.filter(Boolean).length / parts.length;
  };
  const line = (x: number, y: number) => x > 90 && x < 92 && y > 10 && y < 70;
  const opaque = picture(110, 80, (x, y) => (line(x, y) ? [0, 0, 0, 255] : [0, 1, 2].map((channel) => [240, 240, 220][channel]! + ([30, 90, 160][channel]! - [240, 240, 220][channel]!) * inside(x, y)).concat(255)));
  const clear = picture(110, 80, (x, y) => (line(x, y) ? [0, 0, 0, 255] : [30, 90, 160, Math.round(inside(x, y) * 255)]));
  const found = async ({ pixels, width, height }: ReturnType<typeof picture>) => (await loadTracer(pixels, width, height)).areas(250).map(({ color, opacity }) => [color, opacity]);
  expect(await found(opaque)).toEqual([['#f0f0dc', 1], ['#1e5aa0', 1], ['#000000', 1]]);
  expect(await found(clear)).toEqual([['#1e5aa0', 1], ['#000000', 1]]);
});

it('finds as many areas as are asked for', async () => {
  const random = numbers(9);
  const shades = Array.from({ length: 64 }, () => [0, 1, 2].map(() => Math.floor(random() * 256)));
  const { pixels, width, height } = picture(160, 160, (x, y) => [...shades[Math.floor(x / 20) + 8 * Math.floor(y / 20)]!, 255]);
  const { areas } = await loadTracer(pixels, width, height);
  const counts = [0, 51, 102, 255].map((detail) => areas(detail).length);
  expect(counts[0]).toBe(1);
  expect(counts[1]).toBeLessThan(counts[2]!);
  expect(counts[2]).toBeLessThan(counts[3]!);
  expect(counts[3]).toBe(64);
  expect((await loadTracer(new Uint8Array(400), 10, 10)).areas(200)).toEqual([]);
});

it('makes lines of a drawing along their middle, as wide as they are', async () => {
  // One gets wider from 2 to 10 pixels, one is a ring of 6, and paper is a light gray.
  const { pixels, width, height } = picture(200, 120, (x, y) => (
    (x > 20 && x < 180 && Math.abs(y - 20) < 1 + ((x - 20) / 160) * 4) || Math.abs(Math.hypot(x - 100, y - 75) - 25) < 3 ? [10, 20, 90, 255] : [230, 230, 230, 255]
  ));
  const { lines, darkness } = await loadTracer(pixels, width, height);
  expect(darkness).toBeGreaterThan(40);
  expect(darkness).toBeLessThanOrEqual(230);
  const found = lines(darkness);
  expect(found.map(({ color, opacity }) => [color, opacity])).toEqual([['#0a145a', 1], ['#0a145a', 1]]);
  const open = found.find(({ lines: [line] }) => !line!.closed)!;
  const ring = found.find(({ lines: [line] }) => line!.closed)!;
  expect(open.width).toBeGreaterThan(8);
  expect(open.width).toBeLessThan(10.5);
  const [{ start, curves, widths }] = open.lines as [TracedShape['lines'][number]];
  const places = widths.map(({ at, share }) => {
    const index = Math.min(Math.floor(at), curves.length - 1);
    return { x: point([curves[index - 1]?.[2] ?? start, ...curves[index]!], at - index).x, width: share * open.width! };
  });
  // Toward its cut wide end the line is the round one of a pen.
  for (const { x, width } of places.filter(({ x }) => x < 174)) {
    expect(Math.abs(width - (2 + (x - 20) / 20)), `${width} at ${x}`).toBeLessThan(1);
  }
  expect(curves.every(([, , { x, y }]) => x > 174 || Math.abs(y - 20) < 1)).toBe(true);
  expect(ring.width).toBeCloseTo(6, 0);
  expect(ring.lines[0]!.widths).toEqual([]);
  expect(ring.lines[0]!.curves.every(([, , { x, y }]) => Math.abs(Math.hypot(x - 100, y - 75) - 25) < 1)).toBe(true);
  expect(lines(5)).toEqual([] satisfies TracedShape[]);
});

it('is built from the Rust sources beside it', () => {
  expect(readFileSync(new URL('../wasm/manifest.sha256', import.meta.url), 'utf8'), 'Run pnpm --filter @taperpaint/geometry build:wasm').toBe(manifest());
});

/** A picture whose pixels, asked for in their middle, are red, green, blue and alpha, before the colors are times that. */
function picture(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  const pixels = Array.from({ length: width * height }, (_, at) => {
    const [r, g, b, alpha] = pixel((at % width) + 0.5, Math.floor(at / width) + 0.5) as [number, number, number, number];
    return [r, g, b].map((channel) => Math.round((channel * alpha) / 255)).concat(alpha);
  });
  return { pixels: Uint8Array.from(pixels.flat()), width, height };
}

/** Points where `result` does not cover what it should. What lies nearer to an outline than short straight lines tell is left out. */
function wrong([a, b]: [Contour[], Contour[]], how: Combination, result: Contour[], random = numbers(3)): Point[] {
  return Array.from({ length: 40 }, () => ({ x: random() * 110 - 5, y: random() * 110 - 5 })).filter((point) => (
    !nearOutline([...a, ...b], point) && covers[how](winding(a, point) !== 0, winding(b, point) !== 0) !== (winding(result, point) !== 0)
  ));
}

/** Points that `result`, the area of the outline `area` moved by `distance`, should cover and does not, or the other way. */
function misplaced(area: Contour[], distance: number, result: Contour[], random = numbers(3)): Point[] {
  return Array.from({ length: 40 }, () => ({ x: random() * 160 - 30, y: random() * 160 - 30 })).filter((point) => {
    const beyond = distanceTo(area, point) * (winding(area, point) ? -1 : 1) - distance;
    return Math.abs(beyond) > 0.1 && beyond < 0 !== (winding(result, point) !== 0);
  });
}

function backwards({ start, curves }: Contour): Contour {
  const ends = [start, ...curves.map(([, , end]) => end)];
  return { start: ends.at(-1)!, curves: curves.map(([out, into], index) => [into, out, ends[index]!] as const).reverse() };
}

/** The straight lines that stand for the curves of `contours`. */
function flat(contours: readonly Contour[]): [Point, Point][] {
  return contours.flatMap((contour) => {
    let lines = flattened.get(contour);
    if (!lines) {
      lines = contour.curves.flatMap((curve, index) => {
        const whole = [contour.curves[index - 1]?.[2] ?? contour.start, ...curve] as const;
        return Array.from({ length: 64 }, (_, step): [Point, Point] => [point(whole, step / 64), point(whole, (step + 1) / 64)]);
      });
      flattened.set(contour, lines);
    }

    return lines;
  });
}

const flattened = new WeakMap<Contour, [Point, Point][]>();

function winding(contours: readonly Contour[], { x, y }: Point): number {
  return flat(contours).reduce((count, [a, b]) => {
    const side = (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y);
    return count + (a.y <= y && b.y > y && side > 0 ? 1 : a.y > y && b.y <= y && side < 0 ? -1 : 0);
  }, 0);
}

function nearOutline(contours: readonly Contour[], point: Point): boolean {
  return distanceTo(contours, point) < 0.1;
}

function distanceTo(contours: readonly Contour[], { x, y }: Point): number {
  return flat(contours).reduce((least, [a, b]) => {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const share = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.min(least, Math.hypot(a.x + share * dx - x, a.y + share * dy - y));
  }, Infinity);
}

function point([p0, p1, p2, p3]: Curve, t: number): Point {
  const s = 1 - t;
  const at = (axis: 'x' | 'y') => s * s * s * p0[axis] + 3 * s * s * t * p1[axis] + 3 * s * t * t * p2[axis] + t * t * t * p3[axis];
  return { x: at('x'), y: at('y') };
}

/** `contours` from where each of them lies highest and then farthest left, which is where they start for a comparison. */
function turned(contours: readonly Contour[]): Contour[] {
  return contours.map(({ curves }) => {
    const [first] = curves.map(([, , end], index) => ({ end, index })).sort((a, b) => a.end.y - b.end.y || a.end.x - b.end.x) as [{ end: Point; index: number }];
    return { start: first.end, curves: [...curves.slice(first.index + 1), ...curves.slice(0, first.index + 1)] };
  });
}

function minus(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}

function cross(a: Point, b: Point): number {
  return a.x * b.y - a.y * b.x;
}

function halved([p0, p1, p2, p3]: Curve): [[Point, Point, Point], [Point, Point, Point]] {
  const [a, b, c] = [mix(p0, p1), mix(p1, p2), mix(p2, p3)];
  const [d, e] = [mix(a, b), mix(b, c)];
  return [[a, d, mix(d, e)], [e, c, p3]];
}

function mix(a: Point, b: Point, share = 0.5): Point {
  return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
}

/** The same numbers from 0 to 1 on every run. */
function numbers(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
