import { TILE_SIZE } from './brush';
import { coverageTile, MASK_TILE_PIXELS, maskCoverage } from './layerMask';
import { readAhead } from './readAhead';
import { packTile, TILE_BYTES, tileCoordinates, tileHasAlpha, unpackTile, type TileData } from './tilePixels';

/**
 * The tiles of a plane moved by `dx` and `dy` whole pixels: a layer's pixels, or with `outside` the coverage of a mask,
 * which has that value where it has no tile. `read` loads a tile version, and `stage` stores each new tile. A move by
 * whole tiles keeps the versions. Reads every tile once, some ahead of time, and holds only those and the rows of tiles it is cutting.
 */
export async function shiftTiles(
  tiles: ReadonlyMap<string, TileData>,
  { dx, dy, outside }: { dx: number; dy: number; outside?: number },
  read: (data: TileData) => Promise<Uint8Array>,
  stage: (pixels: Uint8Array) => Promise<TileData>
): Promise<Map<string, TileData>> {
  const [tilesX, tilesY] = [Math.floor(dx / TILE_SIZE), Math.floor(dy / TILE_SIZE)];
  const [restX, restY] = [dx - tilesX * TILE_SIZE, dy - tilesY * TILE_SIZE];
  const moved = new Map<string, TileData>();
  const sources = [...tiles]
    .map(([key, data]) => ({ at: tileCoordinates(key), data }))
    .sort((a, b) => a.at[1] - b.at[1] || a.at[0] - b.at[0]);
  if (!restX && !restY) {
    for (const { at, data } of sources) {
      moved.set(`${at[0] + tilesX},${at[1] + tilesY}`, data);
    }

    return moved;
  }

  const bytes = outside === undefined ? 4 : 1;
  /** Tiles being cut, by key, with the row of source tiles that is the last to reach them. */
  const cutting = new Map<string, { pixels: Uint8Array; lastRow: number }>();
  const finish = async (before: number) => {
    for (const [key, { pixels, lastRow }] of cutting) {
      if (lastRow >= before) {
        continue;
      }

      cutting.delete(key);
      const tile = outside === undefined ? (tileHasAlpha(pixels) ? packTile(pixels) : undefined) : coverageTile(pixels, outside);
      if (tile) {
        moved.set(key, await stage(tile));
      }
    }
  };

  // Storage answers many reads in about the time of one.
  const readSource = readAhead(sources.map(({ data }) => data), read);
  for (const { at: [x, y], data } of sources) {
    await finish(y);
    const loaded = await readSource(data);
    const pixels = outside === undefined ? unpackTile(loaded) : maskCoverage(loaded, outside);
    for (const row of restY ? [0, 1] : [0]) {
      for (const column of restX ? [0, 1] : [0]) {
        const key = `${x + tilesX + column},${y + tilesY + row}`;
        let target = cutting.get(key);
        if (!target) {
          target = {
            pixels: outside === undefined ? new Uint8Array(TILE_BYTES) : new Uint8Array(MASK_TILE_PIXELS).fill(outside),
            lastRow: y + row
          };
          cutting.set(key, target);
        }

        // The source's pixels from `fromX` land at the start of the next tile, those before it at `restX`.
        const fromX = column ? TILE_SIZE - restX : 0;
        const width = column ? restX : TILE_SIZE - restX;
        const toX = column ? 0 : restX;
        for (let line = row ? TILE_SIZE - restY : 0; line < (row ? TILE_SIZE : TILE_SIZE - restY); line++) {
          const from = (line * TILE_SIZE + fromX) * bytes;
          const to = ((line + restY - row * TILE_SIZE) * TILE_SIZE + toX) * bytes;
          target.pixels.set(pixels.subarray(from, from + width * bytes), to);
        }
      }
    }
  }

  await finish(Infinity);
  return moved;
}
