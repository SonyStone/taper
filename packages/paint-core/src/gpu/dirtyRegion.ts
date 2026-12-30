import { TILE_SIZE } from '../brush';
import { worldToScreen, type Camera, type ViewSize } from '../camera';
import { tileCoordinates } from '../tilePixels';
import type { PaintBounds } from './paintBounds';

/** Integer framebuffer rectangle covering changed tiles, clipped to the viewport. */
export type DirtyRegion = { x: number; y: number; width: number; height: number };

/** A rectangle of the drawing along its axes, in its pixels. */
export type DrawingArea = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * Includes a two-pixel raster/filter margin and handles rotated/mirrored tiles. Offscreen changes return undefined.
 * `area` is a further part of the drawing that changed.
 */
export function dirtyRegion(
  tiles: ReadonlyMap<string, PaintBounds | undefined>,
  camera: Camera,
  size: ViewSize,
  pixels: ViewSize,
  area?: DrawingArea
): DirtyRegion | undefined {
  let minX = pixels.width,
    minY = pixels.height,
    maxX = 0,
    maxY = 0;

  // Cover the coarser trilinear level, including half a texel of linear filtering
  // on either side. At high magnification that fringe can span many screen pixels.
  const scale = camera.zoom * Math.min(pixels.width / size.width, pixels.height / size.height);
  const texel = Math.min(TILE_SIZE, Math.max(1, 2 ** (Math.floor(-Math.log2(scale)) + 1)));

  const reach = (x: number, y: number) => {
    const point = worldToScreen({ x, y }, camera, size);
    const [px, py] = [(point.x * pixels.width) / size.width, (point.y * pixels.height) / size.height];
    minX = Math.min(minX, Math.floor(px) - 2);
    minY = Math.min(minY, Math.floor(py) - 2);
    maxX = Math.max(maxX, Math.ceil(px) + 2);
    maxY = Math.max(maxY, Math.ceil(py) + 2);
  };

  if (area) {
    for (const x of [area.minX - texel, area.maxX + texel]) {
      for (const y of [area.minY - texel, area.maxY + texel]) {
        reach(x, y);
      }
    }
  }

  for (const [key, bounds] of tiles) {
    const [tx, ty] = tileCoordinates(key);
    const left = bounds ? lower(bounds.x, texel) : 0;
    const top = bounds ? lower(bounds.y, texel) : 0;
    const right = bounds ? upper(bounds.x + bounds.width, texel) : TILE_SIZE;
    const bottom = bounds ? upper(bounds.y + bounds.height, texel) : TILE_SIZE;

    for (const dx of [left, right]) {
      for (const dy of [top, bottom]) {
        reach(tx * TILE_SIZE + dx, ty * TILE_SIZE + dy);
      }
    }
  }

  const x = Math.max(0, minX),
    y = Math.max(0, minY);
  const width = Math.min(pixels.width, maxX) - x,
    height = Math.min(pixels.height, maxY) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

function lower(value: number, texel: number) {
  return Math.max(0, (Math.floor(value / texel) - 0.5) * texel);
}

function upper(value: number, texel: number) {
  return Math.min(TILE_SIZE, (Math.ceil(value / texel) + 0.5) * texel);
}
