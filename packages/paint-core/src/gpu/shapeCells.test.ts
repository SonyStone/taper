import { expect, it } from 'vitest';
import type { Point } from '../camera';
import { shapeAt, type VectorShape } from '../vectorShapes';
import { cellInts, keptCells, shapeCells, type ShapeItem } from './shapeCells';

const path = (contours: readonly (readonly Point[])[], extra: Partial<VectorShape> = {}): VectorShape => ({
  id: 'p', matrix: [1, 0, 0, 1, 0, 0], fill: '#ff0000', geometry: { kind: 'path', subpaths: contours.map((nodes) => ({ closed: true, nodes: [...nodes] })) }, ...extra
});

it('knows in every cell what covers a point from the sides of that cell alone', () => {
  const random = seeded(7);
  for (let round = 0; round < 40; round++) {
    // Corners on whole numbers often lie on the very edges of cells, and upright and level sides along them.
    const whole = round % 2 === 0;
    const contours = Array.from({ length: 1 + (round % 3) }, () => Array.from({ length: 3 + Math.floor(random() * 9) }, () => {
      const [x, y] = [random() * 300 - 80, random() * 220 + 40];
      return whole ? { x: Math.round(x / 8) * 8, y: Math.round(y / 8) * 8 } : { x, y };
    }));
    const shape = path(contours);
    const [item] = shapeCells(shape, round % 5 === 0 ? 2 : -1 + (round % 3));
    const wrong: string[] = [];
    for (let index = 0; index < 400; index++) {
      const point = { x: random() * 320 - 90, y: random() * 240 + 30 };
      const around = winding(contours, point);
      const near = [-0.02, 0.02].some((x) => [-0.02, 0.02].some((y) => winding(contours, { x: point.x + x, y: point.y + y }) !== around));
      if (!near && (coverAt(item!, point) !== 0) !== (around !== 0)) {
        wrong.push(`${round}: ${point.x} ${point.y}`);
      }
    }

    expect(wrong).toEqual([]);
  }
});

it('paints the inside of a shape as a few long runs, and nothing outside', () => {
  const square = path([[{ x: 0, y: 0 }, { x: 1600, y: 0 }, { x: 1600, y: 1600 }, { x: 0, y: 1600 }]]);
  const [item] = shapeCells(square, 0);
  const runs = runsOf(item!);
  const plain = runs.filter(({ sides }) => !sides);
  // One for each row of cells between the upper and the lower edge.
  expect(plain.length).toBeLessThanOrEqual(1600 / item!.cell);
  expect(plain.reduce((sum, { length }) => sum + length, 0) * item!.cell ** 2).toBeGreaterThan((1600 - 2.5 * item!.cell) ** 2);
  expect(runs.length - plain.length).toBeLessThan((4 * 1600) / item!.cell + 8);
  const ring = path([
    [{ x: 0, y: 0 }, { x: 1600, y: 0 }, { x: 1600, y: 1600 }, { x: 0, y: 1600 }], [{ x: 200, y: 200 }, { x: 200, y: 1400 }, { x: 1400, y: 1400 }, { x: 1400, y: 200 }]
  ]);
  const [hollow] = shapeCells(ring, 0);
  expect(runsOf(hollow!).filter(({ x, y }) => x > 260 && x < 1300 && y > 260 && y < 1300)).toEqual([]);
});

it('paints a line together with the last fill, and keeps the cells of the last two levels', () => {
  const shape = path([[{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 40, y: 80 }]], { stroke: { color: '#0000ff', width: 9 }, opacity: 0.5 });
  const items = shapeCells(shape, 0);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ fill: [1, 0, 0, 1], line: [0, 0, 1, 1], opacity: 0.5 });
  const at = { x: 45, y: 2 };
  expect([coverAt(items[0]!, at, 'line') !== 0, coverAt(items[0]!, { x: 40, y: 30 }, 'line') !== 0]).toEqual([!!shapeAt([{ ...shape, fill: undefined } as VectorShape], at, 0), false]);

  expect(shapeCells(shape, 0)).toBe(items);
  const closer = shapeCells(shape, 2);
  expect(shapeCells(shape, 0)).toBe(items);
  expect(keptCells(shape, 6)).toEqual({ level: 2, items: closer });
  expect(keptCells(path([]), 0)).toBeUndefined();
  expect(shapeCells(path([]), 0)).toEqual([]);
});

/** The runs of cells of `item`, by where they begin on the drawing. */
function runsOf({ cells, cell, left, top }: ShapeItem) {
  return Array.from({ length: cells.length / cellInts }, (_, index) => {
    const [place, length, , , fills, , lines] = cells.subarray(index * cellInts) as unknown as number[];
    return { x: left + (place! & 0xffff) * cell, y: top + (place! >>> 16) * cell, length: length!, sides: fills! + lines! };
  });
}

/** How often the outline of a paint of `item` goes around `point` as its cell tells: what the fragment shader adds up, for a pixel without size. */
function coverAt(item: ShapeItem, point: Point, paint: 'fill' | 'line' = 'fill'): number {
  const { cells, sides, cell, margin } = item;
  const [x, y] = [(point.x - item.left) / cell, (point.y - item.top) / cell];
  const found = Array.from({ length: cells.length / cellInts }, (_, index) => cells.subarray(index * cellInts, (index + 1) * cellInts)).filter(
    ([place, length]) => Math.floor(y) === place! >>> 16 && x >= (place! & 0xffff) && x < (place! & 0xffff) + length!
  );
  expect(found.length).toBeLessThanOrEqual(1);
  const [run] = found;
  if (!run) {
    return 0;
  }

  const at = paint === 'fill' ? 3 : 5;
  const near = margin / cell;
  const inSquare = (value: number, from: number) => (value - from + near) / (1 + 2 * near);
  const [px, py] = [inSquare(x, run[0]! & 0xffff), inSquare(y, run[0]! >>> 16)];
  let sum = paint === 'fill' ? (run[7]! << 16) >> 16 : run[7]! >> 16;
  for (let index = run[at]!; index < run[at]! + run[at + 1]!; index++) {
    const [from, to] = [sides[index * 2]!, sides[index * 2 + 1]!].map((end) => ({ x: (end & 0xffff) / 65535, y: (end >>> 16) / 65535 }));
    if (from!.y <= py !== to!.y <= py && from!.x + ((py - from!.y) / (to!.y - from!.y)) * (to!.x - from!.x) < px) {
      sum += to!.y > from!.y ? 1 : -1;
    }
  }

  return sum;
}

function winding(contours: readonly (readonly Point[])[], { x, y }: Point): number {
  return contours.reduce((sum, points) => sum + points.reduce((turns, a, index) => {
    const b = points[(index + 1) % points.length]!;
    return a.y <= y !== b.y <= y && a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x) < x ? turns + (b.y > a.y ? 1 : -1) : turns;
  }, 0), 0);
}

function seeded(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}
