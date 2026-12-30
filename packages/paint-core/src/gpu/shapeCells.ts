import { shapeContours } from '../vectorContours';
import { channels, isGradient, type Gradient, type Paint } from '../vectorPaint';
import type { VectorShape } from '../vectorShapes';
import { sidesOf, type CellSides, type Contours } from '../vectorSides';
import { blockNumbers, softParts } from '../vectorSoft';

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
  /**
   * All items of a shape that has several and is see-through or soft: they are put together before they let through as
   * one. What soft ones cover `adds` up, for none lies over another.
   */
  together?: { opacity: number; adds?: true };
  /** The size of the grid on the drawing. */
  width: number;
  height: number;
  /** Its edges run out softly: a cell has a block of `softParts` in place of its sides. */
  soft?: true;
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

  // Where the closest view shows edges run out over less than a pixel, they are as smooth as any.
  if (shape.soft && shape.soft * 2 ** level >= 1) {
    const items = known?.find(({ items }) => items[0]?.soft)?.items ?? softItems(shape);
    made.set(shape, [{ level, items }, ...(known ?? [])].slice(0, 2));
    return items;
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

/** The cells of a shape with soft edges, which serve every view. */
function softItems(shape: VectorShape): readonly ShapeItem[] {
  const parts = softParts(shape);
  const { opacity = 1 } = shape;
  const look = parts.length > 1 ? { opacity: 1, together: { opacity, adds: true as const } } : { opacity };
  return parts.map(({ fill, line, left, top, cell, columns, rows, plain, places, blocks }): ShapeItem => {
    const cells: number[] = [];
    for (let row = 0; row < rows; row++) {
      let run = -1;
      for (let column = 0; column < columns; column++) {
        const index = row * columns + column;
        const [block, through] = [places[index]!, plain[index]!];
        if (block < 0 && !through) {
          run = -1;
        } else if (block < 0 && run >= 0 && cells[run + 7] === turnsOf(through)) {
          cells[run + 1]! += 1;
        } else {
          run = block < 0 ? cells.length : -1;
          cells.push(column | (row << 16), 1, 0, block < 0 ? 0 : (block * blockNumbers) / 4, block < 0 ? 0 : blockNumbers / 4, 0, 0, block < 0 ? turnsOf(through) : 0);
        }
      }
    }

    return {
      left, top, cell, margin: 0, width: columns * cell, height: rows * cell, soft: true, fill: fill === undefined ? none : painted(fill), line: line === undefined ? none : painted(line),
      ...look, cells: Uint32Array.from(cells), sides: new Uint32Array(blocks.buffer)
    };
  });
}

/** What `plain` says of a cell that is painted through, as cells have it. */
function turnsOf(through: number) {
  return through === 1 ? 1 : 1 << 16;
}

type Part = { fill: Contours; line: Contours; fillPaint: ItemPaint; linePaint: ItemPaint };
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
