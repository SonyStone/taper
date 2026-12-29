import { expect, it } from 'vitest';
import { TILE_SIZE } from './brush';
import type { VectorShape } from './vectorShapes';
import { changedTiles, shapeTiles } from './vectorTiles';

/** A shape within the tile of that column. */
const inColumn = (id: string, column: number): VectorShape => ({
  id, geometry: { kind: 'rect', width: 20, height: 20 }, matrix: [1, 0, 0, 1, column * TILE_SIZE + 50, 50], fill: '#000000'
});

it('changes the tiles of a shape that goes over or under others, and no more than those', () => {
  const [a, b, c, d] = [0, 1, 2, 3].map((column) => inColumn(String(column), column)) as [VectorShape, VectorShape, VectorShape, VectorShape];
  expect(changedTiles([a, b, c, d], [a, b, c, d]).size).toBe(0);
  expect([...changedTiles([a, b, c, d], [b, c, d, a])]).toEqual(shapeTiles(a));
  expect([...changedTiles([a, b, c, d], [d, a, b, c])]).toEqual(shapeTiles(d));
  // One that goes, comes or changes besides is no reason to draw the others.
  expect(changedTiles([a, b, c, d], [{ ...b }, c, d])).toEqual(new Set([...shapeTiles(a), ...shapeTiles(b)]));
});
