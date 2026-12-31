import { TILE_SIZE } from '@taperpaint/core/brush';
import { defineDocumentEdit } from '@taperpaint/core/composition/documentEdit';
import { subtreeIds } from '@taperpaint/core/layerTree';
import { tileCoordinates } from '@taperpaint/core/tilePixels';
import { z } from 'zod';

/**
 * Replies with the box around what is painted on some layers and in some folders, a {@link LayerBounds}, or with nothing
 * where that is empty. Changes nothing. Runs in the drawing engine's realm.
 */
export const layerBoundsEdit = defineDocumentEdit({
  id: 'layer-bounds',
  parse: (input: unknown) => z.object({ ids: z.array(z.string()) }).parse(input),
  async run({ nodes, readTile }, { ids }) {
    const inside = new Set(ids.flatMap((id) => subtreeIds(nodes, id)));
    const tiles = nodes.flatMap((node) => (node.kind !== 'group' && inside.has(node.id) ? [...node.tiles] : []));
    return { changes: [], reply: await paintedBounds(tiles, readTile) };
  }
});

/** Document pixels, `right` and `bottom` past the last ones. */
export type LayerBounds = { left: number; top: number; right: number; bottom: number };

/**
 * The box around what is painted in tiles by their keys, each of which has some, of one or several layers. Only those at
 * the rim are read, so that a large layer takes no longer than its outline is long.
 */
export async function paintedBounds<Tile>(
  tiles: readonly (readonly [key: string, tile: Tile])[], read: (tile: Tile) => Promise<Uint8Array>
): Promise<LayerBounds | undefined> {
  if (!tiles.length) {
    return undefined;
  }

  const places = tiles.map(([key, tile]) => ({ tile, at: tileCoordinates(key) }));
  const [xs, ys] = [places.map(({ at }) => at[0]), places.map(({ at }) => at[1])];
  const rim = { left: least(xs), top: least(ys), right: most(xs), bottom: most(ys) };
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { tile, at: [x, y] } of places) {
    if (x !== rim.left && x !== rim.right && y !== rim.top && y !== rim.bottom) {
      continue;
    }

    const pixels = await read(tile);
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

function least(places: readonly number[]) {
  return places.reduce((a, b) => Math.min(a, b));
}

function most(places: readonly number[]) {
  return places.reduce((a, b) => Math.max(a, b));
}
