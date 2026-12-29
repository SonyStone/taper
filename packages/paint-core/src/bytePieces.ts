import { packTile, TILE_BYTES, unpackTile, type TileData } from './tilePixels';

/** Cuts `bytes` into pieces that can be stored like tiles; `joinBytes` puts them together. */
export function cutBytes(bytes: Uint8Array): Uint8Array[] {
  const pieces: Uint8Array[] = [];
  for (let start = 0; start < bytes.length; start += TILE_BYTES) {
    const piece = new Uint8Array(TILE_BYTES);
    piece.set(bytes.subarray(start, start + TILE_BYTES));
    pieces.push(packTile(piece));
  }

  return pieces;
}

/** The `length` bytes that `cutBytes` made `pieces` of, each read with `read`. */
export async function joinBytes(pieces: readonly TileData[], length: number, read: (tile: TileData) => Promise<Uint8Array>): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  for (const [index, piece] of pieces.entries()) {
    const start = index * TILE_BYTES;
    bytes.set(unpackTile(await read(piece)).subarray(0, length - start), start);
  }

  return bytes;
}
