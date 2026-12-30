import { expect, it } from 'vitest';
import { TILE_SIZE } from './brush';
import { movedPrints, printOf, type Print } from './strokePrint';

const red = [200, 40, 10] as const;

/** A tile of `ground` with `pixels` at their places. */
function tile(pixels: readonly (readonly [x: number, y: number, ...rgba: number[]])[], ground = 0) {
  const tile = new Uint8Array(TILE_SIZE * TILE_SIZE * 4).fill(ground);
  pixels.forEach(([x, y, ...rgba]) => tile.set(rgba, (y * TILE_SIZE + x) * 4));
  return tile;
}

it('keeps the box that a stroke painted, as coverage where all of it has the color of the stroke', () => {
  expect(printOf(tile([[10, 20, 200, 40, 10, 255], [12, 21, 100, 20, 5, 128]]), red, false)).toEqual({
    x: 10, y: 20, width: 3, height: 2, color: red, pixels: Uint8Array.of(255, 0, 0, 0, 0, 128)
  });
  expect(printOf(tile([]), red, false)).toBeUndefined();
});

it('keeps the pixels of a stroke of several colors', () => {
  const print = printOf(tile([[255, 255, 200, 40, 10, 255], [254, 255, 0, 90, 0, 100]]), red, false);
  expect(print).toEqual({ x: 254, y: 255, width: 2, height: 1, pixels: Uint8Array.of(0, 90, 0, 100, 200, 40, 10, 255) });
});

it('keeps how much an eraser took of an opaque tile', () => {
  expect(printOf(tile([[0, 3, 55, 55, 55, 55]], 255), red, true)).toEqual({ x: 0, y: 3, width: 1, height: 1, color: red, pixels: Uint8Array.of(200) });
  expect(printOf(tile([], 255), red, true)).toBeUndefined();
});

it('moves prints over the edges of tiles, with nothing lost and no two of them apart', () => {
  // A diagonal line over the corner of four tiles, one pixel in each place, each with an alpha of its own.
  const line = Array.from({ length: 60 }, (_, index) => [226 + index, 226 + index, 100 + index] as const);
  const printsOf = (points: readonly (readonly [number, number, number])[], color: readonly [number, number, number]) => {
    const tiles = new Map<string, [number, number, number, number, number, number][]>();
    for (const [x, y, alpha] of points) {
      const key = `${Math.floor(x / TILE_SIZE)},${Math.floor(y / TILE_SIZE)}`;
      const rgb = red.map((channel) => Math.round((channel * alpha) / 255)) as [number, number, number];
      tiles.set(key, [...tiles.get(key) ?? [], [((x % TILE_SIZE) + TILE_SIZE) % TILE_SIZE, ((y % TILE_SIZE) + TILE_SIZE) % TILE_SIZE, ...rgb, alpha]]);
    }

    return new Map([...tiles].map(([key, pixels]) => [key, printOf(tile(pixels), color, false)!]));
  };
  // Green is not what it was painted with, so that its pixels are kept as they are.
  for (const color of [red, [0, 255, 0] as const]) {
    for (const [dx, dy] of [[0, 0], [3, -5], [-300, 40], [512, -256]] as const) {
      const [moved, wanted] = [movedPrints(printsOf(line, color), dx, dy), printsOf(line.map(([x, y, alpha]) => [x + dx, y + dy, alpha]), color)].map(alphas);
      expect(moved).toEqual(wanted);
    }
  }
});

/** The alpha of every pixel of the drawing that has some, whatever the boxes of the prints. */
function alphas(prints: ReadonlyMap<string, Print>) {
  return Object.fromEntries([...prints].flatMap(([key, { x, y, width, color, pixels }]) => (
    Array.from({ length: pixels.length / (color ? 1 : 4) }, (_, index) => [`${key} ${x + (index % width)},${y + Math.floor(index / width)}`, pixels[color ? index : index * 4 + 3]!] as const)
      .filter(([, alpha]) => alpha)
  )).sort());
}
