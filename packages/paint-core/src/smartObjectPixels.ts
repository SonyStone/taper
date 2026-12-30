import type { Point } from './camera';
import { MAX_DOCUMENT_BYTES, type TileChange } from './document';
import type { ResampleTiles } from './gpu/resampleTiles';
import { bitmapTiles } from './imageTiles';
import { multiplyProjective, stretchOf, type Projective } from './resample/projective';
import { placeRaster } from './resample/transformPlacement';
import { transformRaster, workYield } from './resample/transformRaster';
import type { SmartObject } from './smartObject';
import { packTile, packTileCopy, TILE_BYTES, tileHasAlpha, type TileData } from './tilePixels';

/**
 * The tiles of `picture` drawn where `smartObject` lies, by key. Where it shows smaller than it is, it is first made that
 * much smaller, since resampling reads only the pixels next to each point. `resampleTiles` draws larger ones on the GPU.
 * `check` throws once the result is not wanted any more. Throws for a place that would take too much memory.
 */
export async function smartObjectTiles(
  picture: ImageBitmap,
  source: SmartObject,
  { interpolation = 'smooth', resampleTiles, check }: {
    /** `pixels` takes the nearest pixel, keeping hard edges for pixel art. */
    interpolation?: 'smooth' | 'pixels';
    resampleTiles?: ResampleTiles | undefined;
    check?: (() => void) | undefined;
  } = {}
): Promise<Map<string, Uint8Array>> {
  const { matrix } = source;
  const stretch = interpolation === 'smooth' ? stretchOf(matrix, source) : { x: 1, y: 1 };
  const width = Math.max(1, Math.round(source.width * Math.min(1, stretch.x)));
  const height = Math.max(1, Math.round(source.height * Math.min(1, stretch.y)));
  const placement = multiplyProjective(matrix, [source.width / width, 0, 0, 0, source.height / height, 0, 0, 0, 1]);
  const at = wholeOffset(placement);
  const pause = workYield(check);
  const tiles = await bitmapTiles(picture, { left: at?.x ?? 0, top: at?.y ?? 0, width, height }, pause);
  if (at) {
    return tiles;
  }

  const drawn = new Map<string, Uint8Array>();
  const raster = await transformRaster(tiles, 4, check);
  if (!raster) {
    return drawn;
  }

  let available = MAX_DOCUMENT_BYTES;
  const keep = (key: string, tile: Uint8Array) => {
    available -= tile.byteLength;
    if (available < 0) {
      throw new Error('The smart object needs too much memory at this size. Reduce its scale.');
    }

    drawn.set(key, tile);
  };
  const { targets, mapping, draw } = await placeRaster(raster, { matrix: placement, interpolation }, check);
  const left = new Set(targets.keys());
  if (resampleTiles && interpolation === 'smooth' && targets.size >= worthTheGpu) {
    await resampleTiles(raster, mapping, new Map(targets), (key, pixels) => {
      check?.();
      left.delete(key);
      if (tileHasAlpha(pixels)) {
        keep(key, packTileCopy(pixels));
      }
    });
  }

  for (const key of left) {
    const tile = new Uint8Array(TILE_BYTES);
    if ((await draw(key, tile)) && tileHasAlpha(tile)) {
      keep(key, packTile(tile));
    }

    await pause();
  }

  return drawn;
}

/** The changes that give layer `layerId` the tiles `after` in place of all it has, `before`. */
export function replacedTiles(layerId: string, before: ReadonlyMap<string, TileData>, after: ReadonlyMap<string, TileData>): TileChange[] {
  return Array.from(new Set([...before.keys(), ...after.keys()]), (key) => ({
    layerId, key, before: before.get(key), after: after.get(key)
  }));
}

/** Where `matrix` moves everything by whole pixels, but for rounding of its numbers, without changing it otherwise. */
function wholeOffset(matrix: Projective): Point | undefined {
  const [a, b, x, d, e, y, g, h, i] = matrix.map((value) => value / matrix[8]) as unknown as Projective;
  const offset = { x: Math.round(x), y: Math.round(y) };
  const rounding = 1e-6;
  return [a - 1, b, x - offset.x, d, e - 1, y - offset.y, g, h, i - 1].every((value) => Math.abs(value) < rounding) ? offset : undefined;
}

/** Fewer tiles are drawn as fast without the GPU, which needs them uploaded and read back. */
const worthTheGpu = 16;
