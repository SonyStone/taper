import { packPsdMaskRows, packPsdRows, type PsdPackedLayer, type PsdPackedMask, type PsdPackedRows } from '@taperpaint/psd';
import { TILE_SIZE } from './brush';
import { effectiveCoverage, maskCoverage, type LayerMask } from './layerMask';
import type { DocumentRect } from './layersInView';
import { readAhead } from './readAhead';
import { tileCoordinates, unpackTile, type TileData } from './tilePixels';

/**
 * The pixels of a layer for a Photoshop document, read from its tiles a few rows at a time: those of all layers together,
 * and of a large one alone, may be more than there is memory for.
 */
export function layerRows(tiles: ReadonlyMap<string, TileData>, read: (data: TileData) => Promise<Uint8Array>) {
  const unpacked = async (key: string) => {
    const data = tiles.get(key);
    return data && unpackTile(data instanceof Uint8Array ? data : await read(data));
  };

  return {
    /** The smallest rectangle around the pixels with alpha. Reads the tiles along its edges only. */
    bounds: () => boundsOf([...tiles.keys()], async (key) => tileBounds((await unpacked(key))!, (tile, index) => tile[index * 4 + 3] !== 0)),
    /** The straight RGBA of `rect`, transparent where the layer has nothing. */
    async pixels(rect: DocumentRect): Promise<Uint8Array> {
      const out = new Uint8Array(rect.width * rect.height * 4);
      await Promise.all([...tileKeys(rect)].map(async (key) => {
        const tile = await unpacked(key);
        if (tile) {
          eachTileRow(tileCoordinates(key), rect, (from, to, length) => {
            for (let index = 0; index < length; index++) {
              straighten(tile, (from + index) * 4, out, (to + index) * 4);
            }
          });
        }
      }));
      return out;
    }
  };
}

/** The coverage of a mask for a Photoshop document, read a few rows at a time, and what the format says of it. */
export type MaskRows = Omit<PsdPackedMask, 'bytes' | 'shown'> & {
  /** The coverage of `rect`, which lies within the bounds, a byte per pixel. */
  pixels: (rect: DocumentRect) => Promise<Uint8Array>;
};

/**
 * `mask` as the format has it: its effective coverage, trimmed to where it differs from the coverage outside, which can only
 * be 0 or 255. A mask with another one is written out over the canvas. All of it lies on the drawing.
 */
export async function maskRows(mask: LayerMask, canvas: DocumentRect, read: (data: TileData) => Promise<Uint8Array>): Promise<MaskRows> {
  const { outside, inverted, enabled, linked, tiles } = mask;
  const coverage = async (key: string) => {
    const data = tiles.get(key);
    return data && maskCoverage(data instanceof Uint8Array ? data : await read(data), outside);
  };
  const stored = outside === 0 || outside === 255;
  const drawn = await boundsOf([...tiles.keys()], async (key) => tileBounds((await coverage(key))!, (tile, index) => tile[index] !== outside));
  const { left, top, width, height } = (stored ? drawn : unionBounds(canvas, drawn)) ?? { ...canvas, width: 0, height: 0 };
  const around = effectiveCoverage(outside, inverted);
  return {
    left, top, width, height, enabled, linked, outside: stored ? (around as 0 | 255) : effectiveCoverage(255, inverted) as 0 | 255,
    async pixels(rect) {
      const out = new Uint8Array(rect.width * rect.height).fill(around);
      await Promise.all([...tileKeys(rect)].map(async (key) => {
        const tile = await coverage(key);
        if (tile) {
          eachTileRow(tileCoordinates(key), rect, (from, to, length) => {
            for (let index = 0; index < length; index++) {
              out[to + index] = effectiveCoverage(tile[from + index]!, inverted);
            }
          });
        }
      }));
      return out;
    }
  };
}

/** What a frame at `rect` clips to as a mask, with the folder's own `mask`, if any, in it. */
export function frameRows({ left, top, width, height }: DocumentRect, mask: MaskRows | undefined): MaskRows {
  return {
    left, top, width, height, outside: 0, enabled: true, linked: true,
    async pixels(rect) {
      const out = new Uint8Array(rect.width * rect.height).fill(mask?.enabled ? mask.outside : 255);
      const painted = mask?.enabled && intersect(rect, mask);
      if (painted) {
        const own = await mask.pixels(painted);
        for (let y = 0; y < painted.height; y++) {
          out.set(own.subarray(y * painted.width, (y + 1) * painted.width), (painted.top + y - rect.top) * rect.width + painted.left - rect.left);
        }
      }

      return out;
    }
  };
}

/**
 * The layer `rows` within `rect`, compressed as the file has it whose canvas is `canvas`, without holding its pixels. One
 * that was `opened` from a file can keep what made its pixels there.
 */
export async function packLayer(
  rows: ReturnType<typeof layerRows>, rect: DocumentRect, canvas: Pick<DocumentRect, 'left' | 'top'>, opened: boolean
) {
  const bands = [...tileRows(rect)];
  const next = readAhead(bands, rows.pixels, 2);
  const packed: PsdPackedRows[] = [];
  for (const band of bands) {
    packed.push(await packPsdRows(await next(band), band.width, band.left - canvas.left, band.top - canvas.top, opened));
  }

  const planes = ([0, 1, 2, 3] as const).map((plane) => packedPlane(packed.map(({ lengths, rows }) => ({ lengths: lengths[plane], rows: rows[plane] }))));
  const layer: PsdPackedLayer = {
    left: rect.left - canvas.left, top: rect.top - canvas.top, width: rect.width, height: rect.height,
    bytes: planes.map(({ bytes }) => bytes) as unknown as PsdPackedLayer['bytes'],
    shown: joined(packed.map(({ shown }) => shown))
  };
  return {
    layer,
    /** Its streams, for the place that `assemblePsd` leaves for them. */
    streams: (psb: boolean): Blob[] => planes.flatMap(({ stream }) => stream(psb))
  };
}

/** The mask `rows`, compressed as {@link packLayer} does a layer. */
export async function packMask({ pixels, ...rows }: MaskRows, canvas: Pick<DocumentRect, 'left' | 'top'>, opened: boolean) {
  const bands = [...tileRows(rows)];
  const next = readAhead(bands, pixels, 2);
  const packed: Awaited<ReturnType<typeof packPsdMaskRows>>[] = [];
  for (const band of bands) {
    packed.push(await packPsdMaskRows(await next(band), band.width, band.left - canvas.left, band.top - canvas.top, rows.outside, opened));
  }

  const { bytes, stream } = packedPlane(packed);
  const mask: PsdPackedMask = {
    ...rows, left: rows.left - canvas.left, top: rows.top - canvas.top, bytes, shown: joined(packed.map(({ shown }) => shown))
  };
  return { mask, stream };
}

/** One channel, whose rows were compressed in `parts`. */
function packedPlane(parts: readonly { lengths: Uint32Array; rows: Uint8Array }[]) {
  // A blob need not stay in memory until the file is made of it.
  const rows = new Blob(parts.map(({ rows }) => rows as Uint8Array<ArrayBuffer>));
  return { bytes: rows.size, stream: (psb: boolean) => [new Blob([streamHead(parts.map(({ lengths }) => lengths), psb)]), rows] };
}

/** Compression code 1 and the lengths of the rows, in two bytes, or in four for a PSB. */
function streamHead(lengths: readonly Uint32Array[], psb: boolean) {
  const size = psb ? 4 : 2;
  const head = new DataView(new ArrayBuffer(2 + size * lengths.reduce((sum, { length }) => sum + length, 0)));
  head.setUint16(0, 1);
  let at = 2;
  for (const part of lengths) {
    for (const length of part) {
      if (psb) {
        head.setUint32(at, length);
      } else {
        head.setUint16(at, length);
      }

      at += size;
    }
  }

  return head;
}

/** `rect` cut where rows of tiles meet. */
function* tileRows({ left, top, width, height }: DocumentRect): Generator<DocumentRect> {
  for (let from = top; from < top + height;) {
    const to = Math.min(top + height, (Math.floor(from / TILE_SIZE) + 1) * TILE_SIZE);
    yield { left, top: from, width, height: to - from };
    from = to;
  }
}

/** Calls `copy` for every pixel of `rect` that `tiles` have, with its tile and its index there and in `rect`. */
export function copyTiles(
  tiles: ReadonlyMap<string, Uint8Array>,
  rect: DocumentRect,
  copy: (tile: Uint8Array, from: number, to: number) => void
) {
  for (const key of tileKeys(rect)) {
    const tile = tiles.get(key);
    if (!tile) {
      continue;
    }

    const [tx, ty] = key.split(',').map(Number) as [number, number];
    const right = Math.min(rect.left + rect.width, (tx + 1) * TILE_SIZE);
    const bottom = Math.min(rect.top + rect.height, (ty + 1) * TILE_SIZE);
    for (let y = Math.max(rect.top, ty * TILE_SIZE); y < bottom; y++) {
      for (let x = Math.max(rect.left, tx * TILE_SIZE); x < right; x++) {
        copy(tile, (y - ty * TILE_SIZE) * TILE_SIZE + x - tx * TILE_SIZE, (y - rect.top) * rect.width + x - rect.left);
      }
    }
  }
}

/** The keys of the document tiles that `rect` touches. */
export function* tileKeys(rect: DocumentRect): Generator<string> {
  for (let ty = Math.floor(rect.top / TILE_SIZE); ty * TILE_SIZE < rect.top + rect.height; ty++) {
    for (let tx = Math.floor(rect.left / TILE_SIZE); tx * TILE_SIZE < rect.left + rect.width; tx++) {
      yield `${tx},${ty}`;
    }
  }
}

/**
 * The smallest rectangle around what `inTile` finds in the tiles `keys`, as rectangles within each. Asks for the outermost
 * tiles only, so far as these have something.
 */
async function boundsOf(keys: readonly string[], inTile: (key: string) => Promise<DocumentRect | undefined>): Promise<DocumentRect | undefined> {
  const places = keys.map((key) => ({ key, at: tileCoordinates(key) }));
  const known = new Map<string, Promise<DocumentRect | undefined>>();
  const bounds = (key: string) => {
    const found = known.get(key) ?? inTile(key);
    known.set(key, found);
    return found;
  };
  /** The outermost edge towards `direction` along `axis`, from the outermost row or column of tiles that has any. */
  const edge = async (axis: 0 | 1, direction: 1 | -1) => {
    const order = [...new Set(places.map(({ at }) => at[axis]))].sort((a, b) => (b - a) * direction);
    for (const place of order) {
      const line = await Promise.all(places.filter(({ at }) => at[axis] === place).map(({ key }) => bounds(key)));
      const edges = line.flatMap((rect) => {
        if (!rect) {
          return [];
        }

        const [from, size] = axis ? [rect.top, rect.height] : [rect.left, rect.width];
        return [direction > 0 ? from + size : from];
      });
      if (edges.length) {
        return place * TILE_SIZE + (direction > 0 ? Math.max(...edges) : Math.min(...edges));
      }
    }
  };
  const left = await edge(0, -1);
  if (left === undefined) {
    return undefined;
  }

  const [top, right, bottom] = [(await edge(1, -1))!, (await edge(0, 1))!, (await edge(1, 1))!];
  return { left, top, width: right - left, height: bottom - top };
}

/** The smallest rectangle within a tile around the pixels that `counts` accepts by their index. */
function tileBounds(tile: Uint8Array, counts: (tile: Uint8Array, index: number) => boolean): DocumentRect | undefined {
  let [left, top, right, bottom] = [TILE_SIZE, TILE_SIZE, 0, 0];
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      if (counts(tile, y * TILE_SIZE + x)) {
        left = Math.min(left, x);
        right = Math.max(right, x + 1);
        top = Math.min(top, y);
        bottom = y + 1;
      }
    }
  }

  return left < right ? { left, top, width: right - left, height: bottom - top } : undefined;
}

/** Calls `copy` for each row that the tile at `tx`, `ty` and `rect` share: its first pixel in each of them, and its length. */
function eachTileRow([tx, ty]: readonly [number, number], rect: DocumentRect, copy: (from: number, to: number, length: number) => void) {
  const [x0, y0] = [tx * TILE_SIZE, ty * TILE_SIZE];
  const [left, right] = [Math.max(rect.left, x0), Math.min(rect.left + rect.width, x0 + TILE_SIZE)];
  for (let y = Math.max(rect.top, y0); y < Math.min(rect.top + rect.height, y0 + TILE_SIZE); y++) {
    copy((y - y0) * TILE_SIZE + left - x0, (y - rect.top) * rect.width + left - rect.left, right - left);
  }
}

/** Writes the premultiplied pixel at `from` of `source` as a straight one at `to` of `out`, which starts out zero. */
export function straighten(source: Uint8Array, from: number, out: Uint8Array, to: number) {
  const alpha = source[from + 3]!;
  if (!alpha) {
    return;
  }

  for (let channel = 0; channel < 3; channel++) {
    out[to + channel] = Math.min(255, Math.round((source[from + channel]! * 255) / alpha));
  }

  out[to + 3] = alpha;
}

function joined(parts: readonly Uint8Array[]) {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }

  return all;
}

export function unionBounds(union: DocumentRect | undefined, rect: DocumentRect | undefined): DocumentRect | undefined {
  if (!rect || !union) {
    return rect ?? union;
  }

  const left = Math.min(union.left, rect.left);
  const top = Math.min(union.top, rect.top);
  const right = Math.max(union.left + union.width, rect.left + rect.width);
  const bottom = Math.max(union.top + union.height, rect.top + rect.height);
  return { left, top, width: right - left, height: bottom - top };
}

export function intersect(rect: DocumentRect | undefined, canvas: DocumentRect): DocumentRect | undefined {
  if (!rect) {
    return undefined;
  }

  const left = Math.max(rect.left, canvas.left),
    top = Math.max(rect.top, canvas.top);
  const right = Math.min(rect.left + rect.width, canvas.left + canvas.width);
  const bottom = Math.min(rect.top + rect.height, canvas.top + canvas.height);
  return left < right && top < bottom ? { left, top, width: right - left, height: bottom - top } : undefined;
}
