import type { Point } from '../camera';
import { shapeContours } from '../vectorContours';
import { channels, isGradient, type Gradient, type Paint } from '../vectorPaint';
import type { VectorShape } from '../vectorShapes';

/**
 * A fill, a line or both of one shape, painted at once, as the cells of a grid over it. Only cells an edge passes near
 * have sides to look at; all others are painted through or not at all, and neighbors that look the same are one.
 */
export type ShapeItem = {
  /** The upper left corner of the grid on the drawing, the side of a cell and how far beyond it its sides are known, in document pixels. */
  left: number;
  top: number;
  cell: number;
  margin: number;
  /** A premultiplied color, transparent for none, or a gradient. */
  fill: ItemPaint;
  line: ItemPaint;
  opacity: number;
  /** All items of a see-through shape that has several: they are put together before they let through as one. */
  together?: { opacity: number };
  /** The size of the grid on the drawing. */
  width: number;
  height: number;
  /** {@link cellInts} numbers for each run of cells, from the top row down; see `CellData` of `createShapesDraw`. */
  cells: Uint32Array;
  /** Two numbers for each side: its ends in the square of a cell with its margin, 16 bits for each coordinate. */
  sides: Uint32Array;
};
type Rgba = readonly [number, number, number, number];
export type ItemPaint = Rgba | Gradient;

/** Numbers of a run of cells in {@link ShapeItem}. */
export const cellInts = 8;

/**
 * The cells of `shape` for views that show a document pixel with 2 ** `level` pixels or down to a quarter of that,
 * bottom to top. They are kept for as long as the shape is, for the level asked for last and the one before.
 */
export function shapeCells(shape: VectorShape, level: number): readonly ShapeItem[] {
  const known = made.get(shape);
  const kept = known?.find((entry) => entry.level === level);
  if (kept) {
    return kept.items;
  }

  const pixel = 1 / 2 ** level;
  // In the farthest view a pixel is four times as large, and contours that lie in each other must not both cover a part of one.
  const { fills, line } = shapeContours(shape, precision * pixel, 4 * Math.SQRT2 * pixel);
  const { opacity = 1 } = shape;
  const parts = fills.map(({ color, contours }): Part => ({ fill: contours, line: noContours, fillPaint: painted(color), linePaint: none }));
  if (line) {
    // A line lies over the last of the fills, and lets through together with it.
    const last = parts.pop() ?? { fill: noContours, fillPaint: none };
    parts.push({ ...last, line: line.contours, linePaint: painted(line.color) });
  }

  const grids = parts.flatMap(({ fill, line, fillPaint, linePaint }) => {
    const grid = gridOf(fill, line, pixel);
    return grid ? [{ ...grid, fill: fillPaint, line: linePaint }] : [];
  });
  const look = opacity < 1 && grids.length > 1 ? { opacity: 1, together: { opacity } } : { opacity };
  const items = grids.map((grid) => ({ ...grid, ...look }));
  // Two views, such as the canvas and a small picture of it, ask for the same shape at levels of their own.
  made.set(shape, [{ level, items }, ...(known ?? [])].slice(0, 2));
  return items;
}

/** The cells of `shape` nearest to `level` of those that are kept, if any. */
export function keptCells(shape: VectorShape, level: number): { level: number; items: readonly ShapeItem[] } | undefined {
  const [first, second] = made.get(shape) ?? [];
  return first && second && Math.abs(second.level - level) < Math.abs(first.level - level) ? second : first;
}

/** Shapes never change, and a drag of one leaves the others of its layer as they are. */
const made = new WeakMap<VectorShape, { level: number; items: readonly ShapeItem[] }[]>();

type Part = { fill: Contours; line: Contours; fillPaint: ItemPaint; linePaint: ItemPaint };
type Contours = readonly (readonly Point[])[];
const noContours: Contours = [];

/** Pixels straight sides may stray from the curves at the closest view they are for. */
const precision = 0.08;
/** The side of a cell at that view in pixels, unless that makes more cells than a shape of so few sides needs. */
const cellPixels = 16;

function gridOf(fill: Contours, line: Contours, pixel: number) {
  let [left, top, right, bottom, count] = [Infinity, Infinity, -Infinity, -Infinity, 0];
  for (const points of [...fill, ...line]) {
    count += points.length;
    for (const { x, y } of points) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }

  if (!count) {
    return undefined;
  }

  // Half of the largest pixel around the shape, which it still covers a part of, and around each cell.
  const margin = 2 * pixel;
  [left, top, right, bottom] = [left - margin, top - margin, right + margin, bottom + margin];
  const most = Math.max(16, Math.min(256, 4 * Math.ceil(Math.sqrt(count))));
  const cell = Math.max(cellPixels * pixel, Math.max(right - left, bottom - top) / most);
  const columns = Math.max(1, Math.ceil((right - left) / cell));
  const rows = Math.max(1, Math.ceil((bottom - top) / cell));
  const near = margin / cell;
  const [filled, lined] = [fill, line].map((contours) => sidesOf(contours, left, top, cell, near, columns, rows)) as [CellSides, CellSides];
  return { left, top, cell, margin, width: right - left, height: bottom - top, ...packed(filled, lined, columns, rows) };
}

/** What a paint has in the cells of a grid. */
type CellSides = {
  /** The last side of each cell in `ends`, or -1, and for each side the one before it in its cell, or -1. */
  last: Int32Array;
  before: number[];
  /** Two packed numbers for each side. */
  ends: number[];
  /** For each cell the change of how often the outline goes around the upper left corner of its margin, from the cell on its left. */
  turns: Int32Array;
};

/**
 * Sorts the sides of closed contours into cells. A pixel is covered where the sides to its left add up to more than
 * nothing. In a cell that is how often the outline goes around its upper left corner, what crosses its left edge from
 * there down to the pixel, and what lies between that edge and the pixel. So a cell knows all about its pixels from its
 * own sides, with an upright one added on the left edge wherever a side leaves over it.
 */
function sidesOf(contours: Contours, left: number, top: number, cell: number, near: number, columns: number, rows: number): CellSides {
  const last = new Int32Array(columns * rows).fill(-1);
  const turns = new Int32Array(columns * rows);
  const [before, ends]: [number[], number[]] = [[], []];
  const square = 65535 / (1 + 2 * near);
  const add = (index: number, x0: number, y0: number, x1: number, y1: number, down: boolean) => {
    const [a, b] = [pack(x0, y0), pack(x1, y1)];
    // One that is level adds nothing to any pixel.
    if (a >>> 16 !== b >>> 16) {
      before.push(last[index]!);
      last[index] = before.length - 1;
      ends.push(down ? a : b, down ? b : a);
    }
  };
  const pack = (x: number, y: number) =>
    (Math.max(0, Math.min(65535, Math.round(x * square))) | (Math.max(0, Math.min(65535, Math.round(y * square))) << 16)) >>> 0;

  for (const points of contours) {
    const end = points.at(-1)!;
    let [fromX, fromY] = [(end.x - left) / cell, (end.y - top) / cell];
    for (const point of points) {
      const [toX, toY] = [(point.x - left) / cell, (point.y - top) / cell];
      side(fromX, fromY, toX, toY);
      [fromX, fromY] = [toX, toY];
    }
  }

  return { last, before, ends, turns };

  /** The first column or row whose margin begins beyond `at`, by the very comparison its cells make. */
  function beyond(at: number) {
    let index = Math.max(0, Math.floor(at + near));
    while (index > 0 && index - 1 - near > at) {
      index--;
    }

    while (index - near <= at) {
      index++;
    }

    return index;
  }

  function side(fromX: number, fromY: number, toX: number, toY: number) {
    const down = toY >= fromY;
    const [x0, y0, x1, y1] = down ? [fromX, fromY, toX, toY] : [toX, toY, fromX, fromY];
    if (x0 === x1 && y0 === y1) {
      return;
    }

    const slope = (x1 - x0) / (y1 - y0);
    // Whatever asks where the side is asks here, so that cells beside and below each other agree.
    const across = (y: number) => (y <= y0 ? x0 : y >= y1 ? x1 : x0 + (y - y0) * slope);
    const [firstRow, lastRow] = [Math.max(0, Math.ceil(y0 - 1 - near)), Math.min(rows, beyond(y1)) - 1];
    for (let row = firstRow; row <= lastRow; row++) {
      const [rowTop, rowBottom] = [row - near, row + 1 + near];
      if (y1 <= rowTop) {
        continue;
      }

      const [topY, bottomY] = [Math.max(y0, rowTop), Math.min(y1, rowBottom)];
      const [topX, bottomX] = y0 === y1 ? [x0, x1] : [across(topY), across(bottomY)];
      if (y0 <= rowTop) {
        // It passes the corners of all cells that begin to the right of here.
        const cellAt = beyond(topX);
        if (cellAt < columns) {
          turns[row * columns + cellAt]! += down ? 1 : -1;
        }
      }

      const firstColumn = Math.max(0, Math.ceil(Math.min(topX, bottomX) - 1 - near));
      const lastColumn = Math.min(columns, beyond(Math.max(topX, bottomX))) - 1;
      for (let column = firstColumn; column <= lastColumn; column++) {
        const [cellLeft, cellRight, index] = [column - near, column + 1 + near, row * columns + column];
        let [ax, ay, bx, by] = [topX, topY, bottomX, bottomY];
        const height = (x: number) => Math.max(topY, Math.min(bottomY, topY + ((x - topX) / (bottomX - topX)) * (bottomY - topY)));
        if (topX < cellLeft !== bottomX < cellLeft) {
          const crossing = height(cellLeft);
          if (topX < cellLeft) {
            [ax, ay] = [cellLeft, crossing];
          } else {
            [bx, by] = [cellLeft, crossing];
          }

          // Below here the outline goes around the left edge once more or less.
          add(index, 0, crossing - rowTop, 0, rowBottom - rowTop, down === bottomX < cellLeft);
        }

        // What lies to the right of the cell covers none of its pixels.
        if (ax > cellRight && bx > cellRight) {
          continue;
        }

        if (ax > cellRight) {
          [ax, ay] = [cellRight, height(cellRight)];
        } else if (bx > cellRight) {
          [bx, by] = [cellRight, height(cellRight)];
        }

        add(index, ax - cellLeft, ay - rowTop, bx - cellLeft, by - rowTop, down);
      }
    }
  }
}

/** The runs of cells that paint anything, and the sides of theirs one after another. */
function packed(filled: CellSides, lined: CellSides, columns: number, rows: number): Pick<ShapeItem, 'cells' | 'sides'> {
  const cells: number[] = [];
  const sides: number[] = [];
  const take = ({ last, before, ends }: CellSides, index: number) => {
    const first = sides.length / 2;
    for (let at = last[index]!; at >= 0; at = before[at]!) {
      sides.push(ends[at * 2]!, ends[at * 2 + 1]!);
    }

    return [first, sides.length / 2 - first] as const;
  };
  for (let row = 0; row < rows; row++) {
    let [fillTurns, lineTurns] = [0, 0];
    /** Where the run of cells without sides that the next one may go on begins in `cells`. */
    let run = -1;
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column;
      fillTurns += filled.turns[index]!;
      lineTurns += lined.turns[index]!;
      const plain = filled.last[index]! < 0 && lined.last[index]! < 0;
      if (plain && !fillTurns && !lineTurns) {
        run = -1;
        continue;
      }

      const turns = ((fillTurns & 0xffff) | (lineTurns << 16)) >>> 0;
      if (plain && run >= 0 && cells[run + 7] === turns) {
        cells[run + 1]! += 1;
        continue;
      }

      run = plain ? cells.length : -1;
      const [firstFill, fills] = take(filled, index);
      const [firstLine, lines] = take(lined, index);
      cells.push(column | (row << 16), 1, 0, firstFill, fills, firstLine, lines, turns);
    }
  }

  return { cells: Uint32Array.from(cells), sides: Uint32Array.from(sides) };
}

function painted(paint: Paint): ItemPaint {
  return isGradient(paint) ? paint : (channels(paint).map((channel) => channel / 255).concat(1) as unknown as Rgba);
}

const none: Rgba = [0, 0, 0, 0];
