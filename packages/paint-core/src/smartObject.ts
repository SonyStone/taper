import { cutBytes, joinBytes } from './bytePieces';
import { TILE_BYTES, type TileData } from './tilePixels';

/** A file as it was brought into the drawing, in the pieces of `cutBytes`, which are stored and saved like tiles. */
export type PictureFile = { name: string; type: string; length: number; pieces: readonly TileData[] };

/**
 * What makes a layer a smart object: the picture it shows and where that lies. The pixels of the layer are drawn from
 * the file each time it is placed anew, so that no transform costs any of its detail.
 */
export type SmartObject = {
  /** The id of its file; see the document's `pictures`. */
  file: string;
  /** The size of the picture in its own pixels, upright as it is shown. */
  width: number;
  height: number;
  /**
   * Where the pixels of the picture go: (x, y) of it lies at ((a x + b y + c) / w, (d x + e y + f) / w) of the drawing,
   * where w = g x + h y + i, as `[a, b, c, d, e, f, g, h, i]`.
   */
  matrix: readonly [number, number, number, number, number, number, number, number, number];
};

/** `file` as a drawing keeps it, with an id that is the same for the same bytes. */
export async function pictureFile(file: Blob, name: string): Promise<[id: string, PictureFile]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const id = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [id, { name, type: file.type, length: bytes.length, pieces: cutBytes(bytes) }];
}

/** The file that `picture` keeps, its pieces read with `read`. */
export async function pictureBlob({ type, length, pieces }: PictureFile, read: (tile: TileData) => Promise<Uint8Array>): Promise<Blob> {
  return new Blob([await joinBytes(pieces, length, read) as Uint8Array<ArrayBuffer>], { type });
}

/** How many pieces a file of `length` bytes is cut into. */
export function pieceCount(length: number) {
  return Math.ceil(length / TILE_BYTES);
}
