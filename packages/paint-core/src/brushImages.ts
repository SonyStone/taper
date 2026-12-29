import type { BrushResource } from '@taperpaint/abr-paint/resources';
import { cutBytes, joinBytes } from './bytePieces';
import type { TileData } from './tilePixels';

/**
 * An image of a brush that strokes of the drawing are painted with, one byte of coverage per pixel, in the pieces of
 * `cutBytes`, which are stored and saved like tiles.
 */
export type BrushImage = { width: number; height: number; pieces: readonly TileData[] };

/** `resource` as a drawing keeps it. */
export function brushImage({ width, height, pixels }: Pick<BrushResource, 'width' | 'height' | 'pixels'>): BrushImage {
  return { width, height, pieces: cutBytes(pixels) };
}

/** The coverage of `image`, its pieces read with `read`. */
export async function imageBytes({ width, height, pieces }: BrushImage, read: (tile: TileData) => Promise<Uint8Array>): Promise<Uint8Array> {
  return joinBytes(pieces, width * height, read);
}
