import { TILE_SIZE } from '@taperpaint/core/brush';
import { defineDocumentEdit } from '@taperpaint/core/composition/documentEdit';
import { tileCoordinates } from '@taperpaint/core/tilePixels';
import { z } from 'zod';

/**
 * Replies with the box around what is painted on a layer, a {@link LayerBounds}, or with nothing for an empty one. Changes
 * nothing. Runs in the drawing engine's realm.
 */
export const layerBoundsEdit = defineDocumentEdit({
  id: 'layer-bounds',
  parse: (input: unknown) => z.object({ id: z.string() }).parse(input),
  async run({ layers, readTile }, { id }) {
    const tiles = layers.find((layer) => layer.id === id)?.tiles;
    return { changes: [], reply: tiles && (await paintedBounds([...tiles.keys()], (key) => readTile(tiles.get(key)!))) };
  }
});

/** Document pixels, `right` and `bottom` past the last ones. */
export type LayerBounds = { left: number; top: number; right: number; bottom: number };

/**
 * The box around what is painted in tiles, each of which has some. Only those at the rim are read, so that a large layer
 * takes no longer than its outline is long.
 */
export async function paintedBounds(keys: readonly string[], read: (key: string) => Promise<Uint8Array>): Promise<LayerBounds | undefined> {
  if (!keys.length) {
    return undefined;
  }

  const places = keys.map((key) => ({ key, at: tileCoordinates(key) }));
  const [xs, ys] = [places.map(({ at }) => at[0]), places.map(({ at }) => at[1])];
  const rim = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { key, at: [x, y] } of places) {
    if (x !== rim.left && x !== rim.right && y !== rim.top && y !== rim.bottom) {
      continue;
    }

    const pixels = await read(key);
    for (let index = 0; index < TILE_SIZE * TILE_SIZE; index++) {
      if (pixels[index * 4 + 3]) {
        const [column, row] = [x * TILE_SIZE + (index % TILE_SIZE), y * TILE_SIZE + Math.floor(index / TILE_SIZE)];
        bounds.left = Math.min(bounds.left, column);
        bounds.top = Math.min(bounds.top, row);
        bounds.right = Math.max(bounds.right, column + 1);
        bounds.bottom = Math.max(bounds.bottom, row + 1);
      }
    }
  }

  return bounds.left < bounds.right ? bounds : undefined;
}
