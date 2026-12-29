import type { Point } from '@taperpaint/core/camera';
import type { ShapeBounds } from '@taperpaint/core/vectorShapes';

/** A place on one axis that others snap to, and from where to where on the other axis there is something at it. */
type SnapLine = { at: number; from: number; to: number };
/** Upright lines, by their x, and level ones, by their y. */
export type SnapLines = { x: readonly SnapLine[]; y: readonly SnapLine[] };
/** A line to show where something is lined up. */
export type SnapGuide = { from: Point; to: Point };

/** The sides and middles of `boxes`. */
export function snapLines(boxes: readonly ShapeBounds[]): SnapLines {
  return {
    x: boxes.flatMap((box) => boxPlaces(box).x.map((at) => ({ at, from: box.top, to: box.bottom }))),
    y: boxes.flatMap((box) => boxPlaces(box).y.map((at) => ({ at, from: box.left, to: box.right })))
  };
}

/** Where the sides and the middle of `box` are on each axis. */
export function boxPlaces({ left, top, right, bottom }: ShapeBounds): { x: readonly number[]; y: readonly number[] } {
  return { x: [left, (left + right) / 2, right], y: [top, (top + bottom) / 2, bottom] };
}

/**
 * How far to move something whose `places` are to meet a line: on each axis the shortest way within `reach`, or none.
 * `guides` are the lines it then lies on, each as long as what is at it and `extent`, the box of the thing before.
 */
export function snapped(
  places: { x: readonly number[]; y: readonly number[] }, extent: ShapeBounds, lines: SnapLines, reach: number
): { by: Point; guides: SnapGuide[] } {
  const by = { x: shortest(places.x, lines.x, reach), y: shortest(places.y, lines.y, reach) };
  return {
    by,
    guides: [
      ...met(places.x, lines.x, by.x, extent.top + by.y, extent.bottom + by.y).map(({ at, from, to }) => ({ from: { x: at, y: from }, to: { x: at, y: to } })),
      ...met(places.y, lines.y, by.y, extent.left + by.x, extent.right + by.x).map(({ at, from, to }) => ({ from: { x: from, y: at }, to: { x: to, y: at } }))
    ]
  };
}

function shortest(places: readonly number[], lines: readonly SnapLine[], reach: number): number {
  let best: number | undefined;
  for (const { at } of lines) {
    for (const place of places) {
      const way = at - place;
      if (Math.abs(way) <= reach && (best === undefined || Math.abs(way) < Math.abs(best))) {
        best = way;
      }
    }
  }

  return best ?? 0;
}

/** The lines that `places` lie on once moved by `by`, one for each place. */
function met(places: readonly number[], lines: readonly SnapLine[], by: number, start: number, end: number): SnapLine[] {
  return places.flatMap((place) => {
    const at = place + by;
    const there = lines.filter((line) => Math.abs(line.at - at) < rounding);
    return there.length
      ? [{ at, from: Math.min(start, ...there.map(({ from }) => from)), to: Math.max(end, ...there.map(({ to }) => to)) }]
      : [];
  });
}

/** What sums of places may be off by, in pixels of the drawing. */
const rounding = 1e-6;
