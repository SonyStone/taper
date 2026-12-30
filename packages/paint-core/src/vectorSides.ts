import type { Point } from './camera';

/** Closed outlines of straight sides. */
export type Contours = readonly (readonly Point[])[];

/** What a paint has in the cells of a grid. */
export type CellSides = {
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
export function sidesOf(contours: Contours, left: number, top: number, cell: number, near: number, columns: number, rows: number): CellSides {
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
