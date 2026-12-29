import { expect, it } from 'vitest';
import type { Point } from './camera';
import { shapeContours } from './vectorContours';
import { shapeAt, type VectorShape } from './vectorShapes';

const line = (nodes: [number, number][], closed: boolean, stroke: Partial<VectorShape['stroke']>): VectorShape => ({
  id: 'l', matrix: [1, 0, 0, 1, 0, 0], stroke: { color: '#112233', width: 20, ...stroke },
  geometry: { kind: 'path', subpaths: [{ closed, nodes: nodes.map(([x, y]) => ({ x, y })) }] }
});
const covers = (shape: VectorShape, x: number, y: number) => winding(shapeContours(shape, 0.1).line!.contours, { x, y }) !== 0;

it('ends a line round, flat or square, and joins it round, cut or pointed, as a canvas does', () => {
  const straight = (stroke: Partial<VectorShape['stroke']>) => line([[0, 0], [100, 0]], false, stroke);
  const beyond = (stroke: Partial<VectorShape['stroke']>) => [[104, 0], [108, 8], [108, 0], [112, 0]].map(([x, y]) => covers(straight(stroke), x!, y!));
  expect(beyond({})).toEqual([true, false, true, false]);
  expect(beyond({ cap: 'butt' })).toEqual([false, false, false, false]);
  expect(beyond({ cap: 'square' })).toEqual([true, true, true, false]);

  const corner = (stroke: Partial<VectorShape['stroke']>) => [[106, -6], [108, -8], [111, -11], [95, 5]].map(([x, y]) => covers(line([[0, 0], [100, 0], [100, 100]], false, stroke), x!, y!));
  expect(corner({})).toEqual([true, false, false, true]);
  expect(corner({ join: 'miter' })).toEqual([true, true, false, true]);
  expect(corner({ join: 'bevel' })).toEqual([false, false, false, true]);
  // A tip sharper than the limit is cut.
  expect(covers(line([[0, 0], [100, 0], [0, 10]], false, { join: 'miter' }), 125, 3)).toBe(false);
});

it('stays behind a flat end that a tight curve comes to, and between the sides of a line everywhere', () => {
  const curl: VectorShape = {
    id: 'l', matrix: [1, 0, 0, 1, 0, 0], stroke: { color: '#112233', width: 11, cap: 'butt', join: 'bevel' },
    geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 38 }, { x: 33, y: 39, in: { x: 16, y: 33 }, out: { x: 50, y: 44 } }, { x: 66, y: 5 }] }] }
  };
  // The line comes to its end along the way from its last handle.
  const along = { x: 16 / Math.hypot(16, 39), y: -39 / Math.hypot(16, 39) };
  for (const precision of [0.1, 0.02, 0.005]) {
    const contours = shapeContours(curl, precision).line!.contours;
    const ahead = Math.max(...contours.flat().map(({ x, y }) => (x - 66) * along.x + (y - 5) * along.y));
    expect(ahead).toBeLessThan(0.01);
    // Whoever adds up what the contours cover needs those inside to keep away from the edge.
    const [outline, ...inside] = shapeContours(curl, precision, 2).line!.contours;
    for (const point of inside.flat()) {
      expect(Math.min(...outline!.map(({ x, y }) => Math.hypot(point.x - x, point.y - y)))).toBeGreaterThan(1.9);
    }
  }
});

it('leaves the middle of a closed line free, and fills between its sides', () => {
  const ring = line([[0, 0], [100, 0], [100, 100], [0, 100]], true, {});
  expect([covers(ring, 50, 50), covers(ring, 50, 5), covers(ring, -6, -6), covers(ring, 5, 50), covers(ring, -9, -9)]).toEqual([false, true, true, true, false]);
});

it('comes as near to the curves as asked, with no more sides than that takes', () => {
  const circle: VectorShape = { id: 'c', matrix: [1, 0, 0, 1, 0, 0], fill: '#ff0000', geometry: { kind: 'ellipse', width: 400, height: 400 } };
  const points = (precision: number) => shapeContours(circle, precision).fills[0]!.contours[0]!;
  const off = (precision: number) => Math.max(...points(precision).map((point, index, all) => {
    const next = all[(index + 1) % all.length]!;
    return 200 - Math.hypot((point.x + next.x) / 2 - 200, (point.y + next.y) / 2 - 200);
  }));
  expect(off(1)).toBeLessThan(1.1);
  expect(off(0.02)).toBeLessThan(0.03);
  expect(points(1).length).toBeLessThan(60);
});

it('covers what the shape does, line and fill', () => {
  const shape: VectorShape = {
    id: 's', matrix: [0.8, 0.6, -0.6, 0.8, 60, 10], fill: '#ff0000', stroke: { color: '#0000ff', width: 9 },
    geometry: { kind: 'path', subpaths: [{ closed: true, nodes: [{ x: 0, y: 0, out: { x: 60, y: -40 } }, { x: 80, y: 60, in: { x: 130, y: 0 }, out: { x: 40, y: 20 } }, { x: 0, y: 60 }] }] }
  };
  const { fills, line } = shapeContours(shape, 0.05);
  const all = [...fills.flatMap(({ contours }) => contours), ...line!.contours];
  const wrong: Point[] = [];
  for (let x = -40.3; x < 160; x += 4.1) {
    for (let y = -40.7; y < 160; y += 4.1) {
      const point = { x, y };
      const edge = [4, 5].map((width) => !!shapeAt([{ ...shape, stroke: { color: '#0000ff', width: width * 2 } }], point, 0));
      if (edge[0] === edge[1] && (winding(all, point) !== 0) !== edge[0]) {
        wrong.push(point);
      }
    }
  }

  expect(wrong).toEqual([]);
});

function winding(contours: readonly Point[][], { x, y }: Point): number {
  return contours.reduce((sum, points) => sum + points.reduce((turns, a, index) => {
    const b = points[(index + 1) % points.length]!;
    const side = (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y);
    return a.y <= y && b.y > y && side > 0 ? turns + 1 : a.y > y && b.y <= y && side < 0 ? turns - 1 : turns;
  }, 0), 0);
}
