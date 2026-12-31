import { TILE_SIZE } from '@taperpaint/core/brush';
import { expect, it, vi } from 'vitest';
import { paintedBounds } from './layerBoundsEdit';

/** A tile painted in the pixels at `places`. */
const tile = (...places: [x: number, y: number][]) => {
  const pixels = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
  places.forEach(([x, y]) => { pixels[(y * TILE_SIZE + x) * 4 + 3] = 1; });
  return pixels;
};

it('finds the box around paint across tiles, and reads only those at the rim', async () => {
  const tiles = new Map<string, Uint8Array>();
  for (const x of [-1, 0, 1]) {
    for (const y of [-1, 0, 1]) {
      tiles.set(`${x},${y}`, tile([10, 10]));
    }
  }
  tiles.set('1,0', tile([100, 3]));
  const read = vi.fn(async (tile: Uint8Array) => tile);
  expect(await paintedBounds([...tiles], read)).toEqual({
    left: 10 - TILE_SIZE, top: 10 - TILE_SIZE, right: TILE_SIZE + 101, bottom: TILE_SIZE + 11
  });
  expect(read).toHaveBeenCalledTimes(8);
  expect(read.mock.calls.some(([tile]) => tile === tiles.get('0,0'))).toBe(false);
  // One layer more, all within the first, takes no reading.
  expect(await paintedBounds([...tiles, ['0,0', tile([5, 5])]], read)).toMatchObject({ left: 10 - TILE_SIZE });
  expect(read).toHaveBeenCalledTimes(16);
  expect(await paintedBounds([], read)).toBeUndefined();
});
