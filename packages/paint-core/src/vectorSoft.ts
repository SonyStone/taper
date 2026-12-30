import { shapeContours, shapePaints } from './vectorContours';
import type { Paint } from './vectorPaint';
import { artAreas, outlineBounds, placedOutline, shapeBounds, type VectorShape } from './vectorShapes';
import { sidesOf, type Contours } from './vectorSides';

/**
 * How far a fill of a shape with soft edges, and the line over it, cover the drawing, as a picture of them that a
 * Gaussian of `soft` pixels has blurred. Such a picture has nothing finer than that Gaussian in it, so a few samples of
 * it show it at every zoom: a third of `soft` apart, with a cubic B-spline between them, whose own blur is taken off before.
 *
 * It is a grid of cells of {@link cellSamples} samples a side. Those an edge is near have their samples as a block, all
 * others are covered through or not at all.
 */
export type SoftPart = {
  /** What is painted as far as each covers; the two add up, since a fill leaves out what the line and later fills cover of it. */
  fill?: Paint;
  line?: Paint;
  /** The upper left corner of the grid and the side of a cell, in pixels of the drawing. */
  left: number;
  top: number;
  cell: number;
  columns: number;
  rows: number;
  /** For each cell without a block whether the fill, 1, or the line, 2, covers it through, or 0. */
  plain: Uint8Array;
  /** For each cell its place among the blocks, or -1. */
  places: Int32Array;
  /**
   * {@link blockNumbers} numbers of 16 bits for each block, row by row: how far the fill and then the line covers each
   * sample, from two samples before its cell to two after it, as far as the spline reaches.
   */
  blocks: Uint16Array;
};

/** The parts of `shape`, which has soft edges. None lies over another: what they cover adds up. One that was only moved or painted anew has them at once. */
export function softParts(shape: VectorShape): readonly SoftPart[] {
  let parts = made.get(shape);
  if (!parts) {
    const { matrix: [, , , , x, y], soft } = shape;
    const { fills, line } = shapePaints(shape);
    const key = keyOf(shape);
    const own = recent.get(key) ?? { x, y, covers: createCovers(shape, soft!) };
    recent.delete(key);
    recent.set(key, own);
    let bytes = 0;
    for (const [older, { covers }] of [...recent].reverse()) {
      bytes += covers.reduce((sum, { blocks }) => sum + blocks.byteLength, 0);
      if (older !== key && bytes > mostRecentBytes) {
        recent.delete(older);
      }
    }

    parts = own.covers.map(({ left, top, ...cover }, index) => ({
      ...cover, left: left + x - own.x, top: top + y - own.y,
      ...(fills[index] !== undefined && { fill: fills[index] }), ...(line !== undefined && index === own.covers.length - 1 && { line })
    }));
    made.set(shape, parts);
  }

  return parts;
}

/** About how much `softParts` has to do for `shape`, in blocks of a shape of one part; nothing where it has them, or for sharp edges. */
export function blocksToMake(shape: VectorShape): number {
  if (!shape.soft || made.has(shape) || recent.has(keyOf(shape))) {
    return 0;
  }

  let length = 0;
  const parts = artAreas(shape);
  for (const { start, curves } of [...(parts.length && shape.fill === undefined ? [] : placedOutline(shape)), ...parts.flatMap(({ curves }) => curves)]) {
    let from = start;
    for (const point of curves.flat()) {
      length += Math.hypot(point.x - from.x, point.y - from.y);
      from = point;
    }
  }

  // An edge has cells on both sides that it runs out into. Those of several parts take several times as long.
  const slow = shapePaints(shape).fills.length > 1 ? 3 : 1;
  return Math.ceil((slow * 2 * length * softSamples) / (shape.soft * cellSamples)) + 4;
}

/** Samples along the side of a cell. */
export const cellSamples = 16;
/** Samples along the side of a block. */
export const blockSide = cellSamples + 4;
export const blockNumbers = 2 * blockSide ** 2;

/**
 * How far `part` covers each pixel of a square of `size` pixels at (`left`, `top`) of the drawing: its fill and its line,
 * from 0 to 1, or undefined where neither reaches.
 */
export function softPixels(part: SoftPart, left: number, top: number, size: number): { fill: Float32Array; line: Float32Array } | undefined {
  const { cell, columns, rows, plain, places, blocks } = part;
  const [across, down] = [tapsOf(left - part.left, size, cell, columns), tapsOf(top - part.top, size, cell, rows)];
  if (!across.runs.length || !down.runs.length) {
    return undefined;
  }

  const covers = { fill: new Float32Array(size * size), line: new Float32Array(size * size) };
  const both = [covers.fill, covers.line];
  const lines = new Float32Array(blockSide * size);
  let any = false;
  for (const { index: row, from: y0, to: y1 } of down.runs) {
    for (const { index: column, from: x0, to: x1 } of across.runs) {
      const index = row * columns + column;
      const block = places[index]!;
      if (block < 0) {
        const cover = both[plain[index]! - 1];
        for (let y = y0; cover && y < y1; y++) {
          cover.fill(1, y * size + x0, y * size + x1);
        }

        any ||= !!cover;
        continue;
      }

      any = true;
      both.forEach((cover, paint) => {
        // First along the rows of samples, then between those.
        for (let sample = 0; sample < blockSide; sample++) {
          const first = block * blockNumbers + sample * blockSide * 2 + paint;
          for (let x = x0; x < x1; x++) {
            let sum = 0;
            for (let tap = 0; tap < 4; tap++) {
              sum += across.weights[x * 4 + tap]! * blocks[first + (across.taps[x]! + tap) * 2]!;
            }

            lines[sample * size + x] = sum / 65535;
          }
        }

        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            let sum = 0;
            for (let tap = 0; tap < 4; tap++) {
              sum += down.weights[y * 4 + tap]! * lines[(down.taps[y]! + tap) * size + x]!;
            }

            cover[y * size + x] = sum;
          }
        }
      });
    }
  }

  return any ? covers : undefined;
}

/** Shapes never change. */
const made = new WeakMap<VectorShape, readonly SoftPart[]>();
/** The covers made last, by everything they come from but where the shape lies, which a drag changes with every frame. */
const recent = new Map<string, { x: number; y: number; covers: Cover[] }>();
const mostRecentBytes = 32 * 2 ** 20;

type Cover = Omit<SoftPart, 'fill' | 'line'>;

/** What the cover of `shape` comes from: neither its paints nor where it lies. */
function keyOf(shape: VectorShape): string {
  const { geometry, matrix: [a, b, c, d], stroke, soft } = shape;
  return JSON.stringify([geometry, a, b, c, d, stroke && { ...stroke, color: undefined }, soft, shapePaints(shape).fills.length]);
}

/** For `size` pixels in a row from `start` on, which cells they are in, the first of the four samples each needs, and their weights. */
function tapsOf(start: number, size: number, cell: number, count: number) {
  const [taps, weights] = [new Int32Array(size), new Float32Array(size * 4)];
  const runs: { index: number; from: number; to: number }[] = [];
  for (let pixel = 0; pixel < size; pixel++) {
    const at = (start + pixel + 0.5) / cell;
    const index = Math.floor(at);
    if (index < 0 || index >= count) {
      continue;
    }

    const last = runs.at(-1);
    if (last?.index === index) {
      last.to = pixel + 1;
    } else {
      runs.push({ index, from: pixel, to: pixel + 1 });
    }

    const place = (at - index) * cellSamples - 0.5;
    const t = place - Math.floor(place);
    taps[pixel] = Math.floor(place) + 1;
    weights.set([(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t ** 2 + 4) / 6, (-3 * t ** 3 + 3 * t ** 2 + 3 * t + 1) / 6, t ** 3 / 6], pixel * 4);
  }

  return { taps, weights, runs };
}

/** What each fill of `shape` covers, the line over the last of them, or the line alone. */
function createCovers(shape: VectorShape, soft: number): Cover[] {
  const sample = soft / softSamples;
  const cell = sample * cellSamples;
  const bounds = shape.stroke ? sharpBounds(shape) : outlineBounds(shape);
  const [left, top] = [bounds.left - sample * edgeSamples, bounds.top - sample * edgeSamples];
  const columns = Math.max(1, Math.ceil((bounds.right + sample * edgeSamples - left) / cell));
  const rows = Math.max(1, Math.ceil((bounds.bottom + sample * edgeSamples - top) / cell));
  const { fills, line } = shapeContours(shape, sample * 0.1, Math.SQRT2 * sample);
  const raster = (contours: Contours, fine = 1) => rasterOf(contours, left, top, cell, columns, rows, cellSamples * fine);
  const grid = { left, top, cell, columns, rows };
  const lined = line && raster(line.contours);
  if (fills.length < 2) {
    return fills.length || line ? [{ ...blurred(fills[0] && raster(fills[0].contours), lined, !!line, columns, rows), ...grid }] : [];
  }

  // Parts often end where others do, and how much of a sample two of them cover together can only be guessed there. So
  // that is done for finer ones.
  const parts: Cover[] = [];
  let over = line && raster(line.contours, finer);
  for (const [index, { contours }] of [...fills.entries()].reverse()) {
    const cover = raster(contours, finer);
    parts.unshift({ ...blurred(coarser(over ? beneath(cover, over) : cover), index === fills.length - 1 ? lined : undefined, index === fills.length - 1 && !!line, columns, rows, true), ...grid });
    over = over ? together(cover, over) : cover;
  }

  return parts;
}

function sharpBounds(shape: VectorShape) {
  const { soft: _, ...sharp } = shape;
  return shapeBounds(sharp);
}

/** How far contours cover each sample of a grid: for cells an edge goes through all of them, and one number for the others. */
type Raster = { through: Uint8Array; samples: Map<number, Float32Array> };

/** `count` is how many samples there are along the side of a cell. */
function rasterOf(contours: Contours, left: number, top: number, cell: number, columns: number, rows: number, count: number): Raster {
  const { last, before, ends, turns } = sidesOf(contours, left, top, cell, 0, columns, rows);
  const through = new Uint8Array(columns * rows);
  const samples = new Map<number, Float32Array>();
  const width = count + 2;
  const sums = new Float32Array(width * count);
  for (let row = 0; row < rows; row++) {
    let around = 0;
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column;
      around += turns[index]!;
      if (last[index]! < 0) {
        through[index] = around ? 1 : 0;
        continue;
      }

      sums.fill(0);
      for (let at = last[index]!; at >= 0; at = before[at]!) {
        addSide(sums, count, ends[at * 2]!, ends[at * 2 + 1]!);
      }

      const own = new Float32Array(count ** 2);
      for (let y = 0; y < count; y++) {
        let sum = around;
        for (let x = 0; x < count; x++) {
          sum += sums[y * width + x]!;
          own[y * count + x] = Math.min(1, Math.abs(sum));
        }
      }

      samples.set(index, own);
    }
  }

  return { through, samples };
}

/**
 * Adds one side of a cell, its ends as `sidesOf` packs them, to `sums`, whose rows add up from the left to how much of
 * each sample lies to the right of its sides.
 */
function addSide(sums: Float32Array, count: number, from: number, to: number) {
  const [width, scale] = [count + 2, count / 65535];
  let [x0, y0, x1, y1] = [(from & 0xffff) * scale, (from >>> 16) * scale, (to & 0xffff) * scale, (to >>> 16) * scale];
  const way = y1 > y0 ? 1 : -1;
  if (way < 0) {
    [x0, y0, x1, y1] = [x1, y1, x0, y0];
  }

  const slope = (x1 - x0) / (y1 - y0);
  for (let row = Math.min(count - 1, Math.floor(y0)); row < count && row < y1; row++) {
    const [startY, endY] = [Math.max(y0, row), Math.min(y1, row + 1)];
    if (endY <= startY) {
      continue;
    }

    const [startX, endX] = [x0 + (startY - y0) * slope, x0 + (endY - y0) * slope];
    const [least, most] = [Math.max(0, Math.min(startX, endX)), Math.min(count, Math.max(startX, endX))];
    const height = (endY - startY) * way;
    for (let column = Math.min(count - 1, Math.floor(least)); column < count && (column < most || column === Math.floor(least)); column++) {
      const [a, b] = [Math.max(least, column), Math.min(most, column + 1)];
      const part = most > least ? (height * (b - a)) / (most - least) : height;
      const right = column + 1 - (a + b) / 2;
      sums[row * width + column]! += part * right;
      sums[row * width + column + 1]! += part * (1 - right);
    }
  }
}

/** What `one` and `other` cover together. */
function together(one: Raster, other: Raster): Raster {
  return combined(one, other, (a, b) => 1 - (1 - a) * (1 - b));
}

/** What `one` covers that `over` does not. */
function beneath(one: Raster, over: Raster): Raster {
  return combined(one, over, (a, b) => a * (1 - b));
}

function combined(one: Raster, other: Raster, both: (a: number, b: number) => number): Raster {
  const samples = new Map<number, Float32Array>();
  for (const index of new Set([...one.samples.keys(), ...other.samples.keys()])) {
    const [a, b] = [one.samples.get(index), other.samples.get(index)];
    const [aThrough, bThrough] = [one.through[index]!, other.through[index]!];
    samples.set(index, (a ?? b)!.map((_, at) => both(a ? a[at]! : aThrough, b ? b[at]! : bThrough)));
  }

  return { samples, through: one.through.map((through, index) => (samples.has(index) ? 0 : both(through, other.through[index]!))) };
}

/** `raster`, which is {@link finer} than others, as those are. */
function coarser({ through, samples }: Raster): Raster {
  const side = cellSamples * finer;
  return { through, samples: new Map([...samples].map(([index, fine]) => {
    const own = new Float32Array(cellSamples ** 2);
    fine.forEach((value, at) => {
      own[Math.floor(Math.floor(at / side) / finer) * cellSamples + Math.floor((at % side) / finer)]! += value / finer ** 2;
    });
    return [index, own];
  })) };
}

/** Samples of shapes of several parts along the side of one of others. */
const finer = 4;

/** The blurred cover of a fill, less what `lined` covers of it unless it is `less` that already, and with `withLine` that of the line. */
function blurred(fill: Raster | undefined, lined: Raster | undefined, withLine: boolean, columns: number, rows: number, less = false): Pick<SoftPart, 'plain' | 'places' | 'blocks'> {
  const plain = new Uint8Array(columns * rows);
  const places = new Int32Array(columns * rows).fill(-1);
  const edges = new Set([...(fill?.samples.keys() ?? []), ...(lined?.samples.keys() ?? [])]);
  // An edge that goes right between two cells is in neither.
  const throughAt = (index: number) => (lined?.through[index] ? 2 : (fill?.through[index] ?? 0));
  for (let index = 0; index < plain.length; index++) {
    if ((index % columns && throughAt(index) !== throughAt(index - 1)) || (index >= columns && throughAt(index) !== throughAt(index - columns))) {
      edges.add(index);
    }
  }

  const near = new Set<number>();
  for (const index of edges) {
    const [column, row] = [index % columns, Math.floor(index / columns)];
    for (let y = Math.max(0, row - 1); y <= Math.min(rows - 1, row + 1); y++) {
      for (let x = Math.max(0, column - 1); x <= Math.min(columns - 1, column + 1); x++) {
        near.add(y * columns + x);
      }
    }
  }

  for (let index = 0; index < plain.length; index++) {
    const through = near.has(index) ? 0 : throughAt(index);
    plain[index] = through === 2 && !withLine ? 0 : through;
  }

  const [around, half] = [new Float32Array(aroundSide ** 2), new Float32Array(aroundSide * blockSide)];
  const blocks: Uint16Array[] = [];
  for (const index of near) {
    const [column, row] = [index % columns, Math.floor(index / columns)];
    const block = new Uint16Array(blockNumbers);
    /** The one value both have all over the cell and around it, if they do. */
    const same = [0, 1].map((paint) => {
      const value = paint && !withLine ? 0 : gather(paint === 1, column, row);
      if (value === undefined) {
        blur(block, paint);
      } else if (value) {
        for (let at = paint; at < blockNumbers; at += 2) {
          block[at] = 65535;
        }
      }

      return value;
    });
    if (same[0] === undefined || same[1] === undefined) {
      places[index] = blocks.length;
      blocks.push(block);
    } else {
      plain[index] = same[1] ? 2 : same[0] ? 1 : 0;
    }
  }

  const all = new Uint16Array(blocks.length * blockNumbers);
  blocks.forEach((block, index) => all.set(block, index * blockNumbers));
  return { plain, places, blocks: all };

  /** Collects the samples in and around a cell. Returns their value where all have the same one. */
  function gather(ofLine: boolean, column: number, row: number): number | undefined {
    let [least, most] = [1, 0];
    for (let y = 0; y < aroundSide; y++) {
      const atY = row * cellSamples + y - aroundSamples;
      const cellY = Math.floor(atY / cellSamples);
      for (let cellX = column - 1; cellX <= column + 1; cellX++) {
        const from = Math.max(0, (cellX - column) * cellSamples + aroundSamples);
        const to = Math.min(aroundSide, (cellX + 1 - column) * cellSamples + aroundSamples);
        const inside = cellY >= 0 && cellY < rows && cellX >= 0 && cellX < columns;
        const index = cellY * columns + cellX;
        const line = inside ? lined?.samples.get(index) : undefined;
        const own = inside ? fill?.samples.get(index) : undefined;
        const [lineThrough, ownThrough] = inside ? [lined?.through[index] ?? 0, fill?.through[index] ?? 0] : [0, 0];
        const first = (atY - cellY * cellSamples) * cellSamples + (column - cellX) * cellSamples - aroundSamples;
        for (let x = from; x < to; x++) {
          const covered = line ? line[first + x]! : lineThrough;
          const value = ofLine ? covered : (own ? own[first + x]! : ownThrough) * (less ? 1 : 1 - covered);
          around[y * aroundSide + x] = value;
          least = Math.min(least, value);
          most = Math.max(most, value);
        }
      }
    }

    return least === most && (least === 0 || least === 1) ? least : undefined;
  }

  function blur(block: Uint16Array, paint: number) {
    for (let y = 0; y < aroundSide; y++) {
      const row = y * aroundSide;
      const first = around[row]!;
      let even = true;
      for (let x = 1; even && x < aroundSide; x++) {
        even = around[row + x] === first;
      }

      if (even) {
        half.fill(first, y * blockSide, (y + 1) * blockSide);
        continue;
      }

      for (let x = 0; x < blockSide; x++) {
        const middle = row + x + kernelReach;
        let sum = kernel[kernelReach]! * around[middle]!;
        for (let off = 1; off <= kernelReach; off++) {
          sum += kernel[kernelReach + off]! * (around[middle - off]! + around[middle + off]!);
        }

        half[y * blockSide + x] = sum;
      }
    }

    for (let y = 0; y < blockSide; y++) {
      const row = (y + kernelReach) * blockSide;
      for (let x = 0; x < blockSide; x++) {
        let sum = kernel[kernelReach]! * half[row + x]!;
        for (let off = 1; off <= kernelReach; off++) {
          sum += kernel[kernelReach + off]! * (half[row - off * blockSide + x]! + half[row + off * blockSide + x]!);
        }

        block[(y * blockSide + x) * 2 + paint] = Math.round(sum * 65535);
      }
    }
  }
}

/** Samples over a length of `soft`. An outline goes between them wherever it does, which with fewer would show in how far its edge runs out. */
const softSamples = 3;
/** Samples the kernel reaches to either side. */
const kernelReach = 9;
/** Samples before a cell that its block needs, and those along the side of all it needs. */
const aroundSamples = 2 + kernelReach;
const aroundSide = cellSamples + 2 * aroundSamples;
/** Samples between the outline and the end of the grid: no fewer than edges reach, and the kernel with the spline. */
const edgeSamples = 12;

/** A Gaussian whose blur, that of samples as squares and that of the spline come to one of {@link softSamples}. */
const kernel = (() => {
  const variance = softSamples ** 2 - 1 / 12 - 1 / 3;
  let [wide, weights]: [number, number[]] = [variance, []];
  // Its ends are cut off, which takes from its variance what a wider one gives back.
  for (let round = 0; round < 20; round++) {
    const bell = Array.from({ length: 2 * kernelReach + 1 }, (_, index) => Math.exp(-((index - kernelReach) ** 2) / (2 * wide)));
    const sum = bell.reduce((total, weight) => total + weight, 0);
    weights = bell.map((weight) => weight / sum);
    wide *= variance / weights.reduce((total, weight, index) => total + weight * (index - kernelReach) ** 2, 0);
  }

  return Float32Array.from(weights);
})();
