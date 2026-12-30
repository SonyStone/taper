import { TILE_SIZE } from './brush';
import type { Point, ViewSize } from './camera';
import { packTile, TILE_BYTES } from './tilePixels';

/**
 * Where a placed image goes: centered on `center`, at one image pixel per document pixel, scaled down to fit `fit` and
 * `maxSide` but never enlarged. The top-left corner snaps to whole document pixels so tiles need no resampling.
 */
export function placeImage(width: number, height: number, center: Point, fit: ViewSize, maxSide = 4096) {
  const scale = Math.min(1, fit.width / width, fit.height / height, maxSide / width, maxSide / height);
  const placedWidth = Math.max(1, Math.round(width * scale));
  const placedHeight = Math.max(1, Math.round(height * scale));
  return {
    left: Math.round(center.x - placedWidth / 2),
    top: Math.round(center.y - placedHeight / 2),
    width: placedWidth,
    height: placedHeight
  };
}

/**
 * The tiles of `bitmap` drawn `width` by `height` pixels large with its top-left corner at document pixel (`left`,
 * `top`), as `imageTiles` cuts them, packed. A smaller size averages the pixels it leaves out. `pause` runs between
 * rows of tiles, so that a large picture needs neither all its pixels at once nor one long stretch of work.
 */
export async function bitmapTiles(
  bitmap: ImageBitmap, { left, top, width, height }: { left: number; top: number; width: number; height: number },
  pause: () => Promise<void> = async () => {}
): Promise<Map<string, Uint8Array>> {
  const sized = width === bitmap.width && height === bitmap.height
    ? bitmap
    : await createImageBitmap(bitmap, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
  const context = new OffscreenCanvas(width, Math.min(height, TILE_SIZE)).getContext('2d', { willReadFrequently: true });
  if (!context) {
    throw new Error('Could not read the image.');
  }

  const tiles = new Map<string, Uint8Array>();
  for (let y = 0; y < height;) {
    const rows = Math.min(height - y, (Math.floor((top + y) / TILE_SIZE) + 1) * TILE_SIZE - top - y);
    context.clearRect(0, 0, width, rows);
    context.drawImage(sized, 0, -y);
    for (const [key, tile] of imageTiles(context.getImageData(0, 0, width, rows).data, width, rows, left, top + y)) {
      tiles.set(key, packTile(tile));
    }

    y += rows;
    await pause();
  }

  if (sized !== bitmap) {
    sized.close();
  }

  return tiles;
}

/**
 * Cuts straight-alpha sRGB RGBA pixels, such as `ImageData`, placed with their top-left corner at document pixel
 * (`left`, `top`) into the document's premultiplied tiles, keyed `"x,y"`. Fully transparent tiles are omitted.
 */
export function imageTiles(pixels: Uint8ClampedArray, width: number, height: number, left: number, top: number) {
  const tiles = new Map<string, Uint8Array>();
  // Whole pixels are read and written at once: a large document has hundreds of millions, most of them clear or opaque.
  const aligned = pixels.byteOffset % 4 ? pixels.slice() : pixels;
  const source = new Uint32Array(aligned.buffer, aligned.byteOffset, width * height);
  for (let ty = Math.floor(top / TILE_SIZE); ty * TILE_SIZE < top + height; ty++) {
    for (let tx = Math.floor(left / TILE_SIZE); tx * TILE_SIZE < left + width; tx++) {
      let tile: Uint32Array | undefined;
      const x0 = Math.max(left, tx * TILE_SIZE),
        x1 = Math.min(left + width, (tx + 1) * TILE_SIZE);
      const y0 = Math.max(top, ty * TILE_SIZE),
        y1 = Math.min(top + height, (ty + 1) * TILE_SIZE);
      for (let y = y0; y < y1; y++) {
        const start = (y - top) * width - left;
        const to = (y - ty * TILE_SIZE) * TILE_SIZE - tx * TILE_SIZE;
        for (let x = x0; x < x1; x++) {
          const pixel = source[start + x]!;
          const alpha = pixel >>> 24;
          if (alpha) {
            tile ??= new Uint32Array(TILE_SIZE * TILE_SIZE);
            tile[to + x] = alpha === 255 ? pixel : premultiplied(pixel, alpha);
          }
        }
      }

      if (tile) {
        tiles.set(`${tx},${ty}`, new Uint8Array(tile.buffer));
      }
    }
  }

  return tiles;
}

/** A straight pixel, its bytes in memory red first, with each color times `alpha`, rounded. */
function premultiplied(pixel: number, alpha: number) {
  const twice = 2 * alpha;
  const red = (((pixel & 255) * twice + 255) / 510) | 0;
  const green = ((((pixel >>> 8) & 255) * twice + 255) / 510) | 0;
  const blue = ((((pixel >>> 16) & 255) * twice + 255) / 510) | 0;
  return (alpha << 24) | (blue << 16) | (green << 8) | red;
}
