import { TILE_SIZE } from './brush';
import { decodeChannel, encodeChannel } from './layerMerge';

/**
 * The paint that lies on top of a tile: `cover` is how it looks with nothing under it, undefined where that is clear, and
 * `through` how much of what is under it shows in each pixel, from 0 to 255. `linear` says that it mixes with that in
 * linear light. With `more` there is something on top that these do not tell, which only the whole tile shows.
 */
export type PaintOnTop = { cover: Uint8Array | undefined; through: Uint8Array; linear: boolean; more: boolean };

/**
 * The tile `whole` once what lies under the paint on `top` is `after` in place of `before`: that paint over `after`, or
 * where there is `more` on top the tile with the difference that shows through. All tiles are premultiplied sRGB,
 * undefined where they are clear. Where nothing changed, the pixels stay as they were.
 */
export function shownThrough(
  whole: Uint8Array | undefined, before: Uint8Array | undefined, after: Uint8Array | undefined, { cover, through, linear, more }: PaintOnTop
): Uint8Array {
  const shown = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
  if (whole) {
    shown.set(whole);
  }

  const [from, to] = [before ?? clear, after ?? clear];
  const [old, now] = [words(from), words(to)];
  const top = more ? shown : cover ?? clear;
  for (let pixel = 0; pixel < through.length; pixel++) {
    if (old[pixel] === now[pixel]) {
      continue;
    }

    const share = through[pixel]! / 255;
    const at = pixel * 4;
    const [topAlpha, toAlpha, fromAlpha] = [top[at + 3]!, to[at + 3]!, more ? from[at + 3]! : 0];
    const alpha = Math.min(255, Math.max(0, topAlpha + (toAlpha - fromAlpha) * share));
    for (let channel = at; channel < at + 3; channel++) {
      const gone = more ? from[channel]! : 0;
      const value = linear
        ? encoded(decoded(top[channel]!, topAlpha) + (decoded(to[channel]!, toAlpha) - decoded(gone, fromAlpha)) * share, alpha)
        : top[channel]! + (to[channel]! - gone) * share;
      shown[channel] = Math.min(alpha, value);
    }

    shown[at + 3] = alpha;
  }

  return new Uint8Array(shown.buffer);
}

const clear = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);

/** The pixels of a tile as numbers that are fast to compare. */
function words(tile: Uint8Array) {
  const { buffer, byteOffset, length } = tile.byteOffset % 4 ? tile.slice() : tile;
  return new Uint32Array(buffer, byteOffset, length / 4);
}

const steps = 4096;
const linearOf = Float32Array.from({ length: 256 }, (_, value) => decodeChannel(value / 255));
const encodedOf = Float32Array.from({ length: steps + 1 }, (_, step) => encodeChannel(step / steps));

/** A premultiplied sRGB channel as premultiplied linear light, both from 0 to 255. */
function decoded(value: number, alpha: number) {
  return alpha ? linearOf[Math.min(255, Math.round((value * 255) / alpha))]! * alpha : 0;
}

function encoded(value: number, alpha: number) {
  return alpha > 0 ? encodedOf[Math.round(Math.min(1, Math.max(0, value / alpha)) * steps)]! * alpha : 0;
}
