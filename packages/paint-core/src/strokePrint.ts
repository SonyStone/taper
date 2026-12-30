import { TILE_SIZE } from './brush';
import { tileCoordinates } from './tilePixels';

/** How what a stroke paints goes over what is under it. */
export type PrintLook = {
  /** Its paint mode, one of `paintModes` of the brush engine. */
  mode: string;
  /** In normal mode it mixes in linear light. */
  linear: boolean;
  /** It takes away what is under it instead of painting. */
  erases: boolean;
  /** It leaves what is under it as opaque as it was. */
  keepsAlpha: boolean;
};

/**
 * What one stroke paints on a tile, by itself: the box of it that is not clear, in pixels of the tile. Most strokes are of
 * one color, sRGB from 0 to 255, and have a byte of coverage for each pixel; others have premultiplied sRGB RGBA.
 */
export type Print = { x: number; y: number; width: number; height: number; color?: readonly [number, number, number]; pixels: Uint8Array };

/**
 * The print of a stroke that left `painted` on a clear tile, premultiplied sRGB, or that erased all but `painted` of an
 * opaque one. `color` is what it painted with, which is all there is to tell where every pixel has it. Undefined where it
 * left the tile as it was.
 */
export function printOf(painted: Uint8Array, color: readonly [number, number, number], erases: boolean): Print | undefined {
  const { buffer, byteOffset } = painted.byteOffset % 4 ? painted.slice() : painted;
  const words = new Uint32Array(buffer, byteOffset, TILE_SIZE * TILE_SIZE);
  const untouched = erases ? 0xffff_ffff : 0;
  let [left, top, right, bottom] = [TILE_SIZE, TILE_SIZE, -1, -1];
  for (let y = 0; y < TILE_SIZE; y++) {
    const row = y * TILE_SIZE;
    let first = 0;
    while (first < TILE_SIZE && words[row + first] === untouched) {
      first++;
    }

    if (first < TILE_SIZE) {
      let last = TILE_SIZE - 1;
      while (words[row + last] === untouched) {
        last--;
      }

      left = Math.min(left, first);
      right = Math.max(right, last);
      top = Math.min(top, y);
      bottom = y;
    }
  }

  if (right < 0) {
    return undefined;
  }

  const [width, height] = [right - left + 1, bottom - top + 1];
  const box = { x: left, y: top, width, height };
  const coverage = new Uint8Array(width * height);
  const [red, green, blue] = color;
  let plain = true;
  for (let y = 0; y < height && plain; y++) {
    for (let x = 0; x < width; x++) {
      const at = ((top + y) * TILE_SIZE + left + x) * 4;
      const alpha = painted[at + 3]!;
      coverage[y * width + x] = erases ? 255 - alpha : alpha;
      if (!erases && (Math.abs(painted[at]! - (red * alpha) / 255) > 1 || Math.abs(painted[at + 1]! - (green * alpha) / 255) > 1 ||
        Math.abs(painted[at + 2]! - (blue * alpha) / 255) > 1)) {
        plain = false;
        break;
      }
    }
  }

  if (plain) {
    return { ...box, color, pixels: coverage };
  }

  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const at = ((top + y) * TILE_SIZE + left) * 4;
    pixels.set(painted.subarray(at, at + width * 4), y * width * 4);
  }

  return { ...box, pixels };
}

/** `prints`, by the keys of their tiles, moved by whole pixels. */
export function movedPrints(prints: ReadonlyMap<string, Print>, dx: number, dy: number): Map<string, Print> {
  // Those of a stroke of one color may still have a tile where it is not told apart.
  const color = [...prints.values()].every((print) => print.color) ? [...prints.values()][0]?.color : undefined;
  const depth = color ? 1 : 4;
  const parts = new Map<string, { print: Print; left: number; top: number }[]>();
  for (const [key, print] of prints) {
    const [column, row] = tileCoordinates(key);
    const [left, top] = [column * TILE_SIZE + print.x + dx, row * TILE_SIZE + print.y + dy];
    for (let y = Math.floor(top / TILE_SIZE); y * TILE_SIZE < top + print.height; y++) {
      for (let x = Math.floor(left / TILE_SIZE); x * TILE_SIZE < left + print.width; x++) {
        const own = parts.get(`${x},${y}`) ?? [];
        own.push({ print, left: left - x * TILE_SIZE, top: top - y * TILE_SIZE });
        parts.set(`${x},${y}`, own);
      }
    }
  }

  return new Map([...parts].map(([key, own]) => {
    const x = Math.max(0, Math.min(...own.map(({ left }) => left)));
    const y = Math.max(0, Math.min(...own.map(({ top }) => top)));
    const width = Math.min(TILE_SIZE, Math.max(...own.map(({ left, print }) => left + print.width))) - x;
    const height = Math.min(TILE_SIZE, Math.max(...own.map(({ top, print }) => top + print.height))) - y;
    const pixels = new Uint8Array(width * height * depth);
    for (const { print, left, top } of own) {
      const source = depth === 1 || !print.color ? print.pixels : colored(print);
      const [from, to] = [Math.max(0, left), Math.min(TILE_SIZE, left + print.width)];
      for (let line = Math.max(0, top); line < Math.min(TILE_SIZE, top + print.height); line++) {
        const at = ((line - top) * print.width + from - left) * depth;
        pixels.set(source.subarray(at, at + (to - from) * depth), ((line - y) * width + from - x) * depth);
      }
    }

    return [key, { x, y, width, height, ...(color && { color }), pixels }] as const;
  }));
}

/** The pixels of a print of one color as premultiplied RGBA. */
function colored({ color, pixels }: Print) {
  const all = new Uint8Array(pixels.length * 4);
  pixels.forEach((alpha, index) => all.set([...color!.map((channel) => Math.round((channel * alpha) / 255)), alpha], index * 4));
  return all;
}

/** The box around `tiles` of a picture, in pixels, or undefined for none. */
export function pictureBounds(tiles: ReadonlyMap<string, unknown>) {
  const places = [...tiles.keys()].map(tileCoordinates);
  const [xs, ys] = [places.map(([x]) => x), places.map(([, y]) => y)];
  return places.length
    ? { left: Math.min(...xs) * TILE_SIZE, top: Math.min(...ys) * TILE_SIZE, right: (Math.max(...xs) + 1) * TILE_SIZE, bottom: (Math.max(...ys) + 1) * TILE_SIZE }
    : undefined;
}
