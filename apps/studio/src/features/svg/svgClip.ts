import { filledParts, paintOf, placedOutline, shapeBounds, type Curves, type ShapeBounds, type VectorShape } from '@taperpaint/core/vectorShapes';
import { outlineData } from '@taperpaint/core/vectorTiles';
import { loadGeometry, type Contour } from '@taperpaint/geometry';
import { areaShape, outlined } from '../shapes';
import { contains, type SvgCoverage } from './svgLayers';

/** What of a file shows: contours to fill by the nonzero rule, and the box they are, or are in. */
export type ClipArea = { contours: readonly Contour[]; box: ShapeBounds; isBox: boolean };

/** The area within a rectangle whose corners go around it. */
export function boxArea(corners: readonly { x: number; y: number }[]): ClipArea {
  const [start, ...others] = corners as [{ x: number; y: number }, ...{ x: number; y: number }[]];
  const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  const box = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(a));
  return {
    contours: [{ start, curves: [...others, start].map((point, index) => [corners[index]!, point, point] as const) }], box,
    isBox: corners.every(({ x, y }) => (near(x, box.left) || near(x, box.right)) && (near(y, box.top) || near(y, box.bottom)))
  };
}

/** What two areas share; one that is undefined is everything. */
export async function sharedArea(a: ClipArea | undefined, b: ClipArea | undefined): Promise<ClipArea | undefined> {
  if (!a || !b) {
    return a ?? b;
  }

  if (a.isBox && contains(a.box, b.box, 0)) {
    return b;
  }

  if (b.isBox && contains(b.box, a.box, 0)) {
    return a;
  }

  const { combine } = await loadGeometry();
  return areaOf(combine([a.contours, b.contours], 'intersect'));
}

/** The area that `shapes`, which are filled, cover together. */
export async function coveredArea(shapes: readonly VectorShape[]): Promise<ClipArea> {
  const { combine } = await loadGeometry();
  return areaOf(combine(shapes.map((shape) => placedOutline(shape).map(curved)), 'unite'));
}

/**
 * What of `shapes` lies in `area`. One that is wholly in it stays as it is, and of others the outline is cut: a line that
 * is cut becomes the area it covers, which `onCut` is told of.
 */
export async function clipped(shapes: readonly VectorShape[], area: ClipArea, onCut?: () => void): Promise<VectorShape[]> {
  const { combine } = await loadGeometry();
  const left: VectorShape[] = [];
  for (const shape of shapes) {
    const bounds = shapeBounds(shape);
    const { box, contours, isBox } = area;
    if (bounds.right <= box.left || bounds.left >= box.right || bounds.bottom <= box.top || bounds.top >= box.bottom || !contours.length) {
      continue;
    }

    if (contains(box, bounds) && (isBox || !combine([cornersOf(bounds), contours], 'subtract').length)) {
      left.push(shape);
      continue;
    }

    const count = left.length;
    // The line of letters that let through would show through them, but not that of one letter, whose area is cut around it.
    const letters = shape.stroke && shape.geometry.kind === 'text' && (shape.opacity !== undefined || shape.soft !== undefined);
    const whole = letters ? await outlined(shape, 'letters') : [shape];
    for (const part of shape.stroke ? (await Promise.all(whole.map((own) => outlined(own, 'line')))).flat() : whole) {
      for (const { fill, part: filled } of filledParts(part)) {
        const cut = areaShape(combine([placedOutline(filled).map(curved), contours], 'intersect'), { ...paintOf(part), fill });
        if (cut) {
          left.push(cut);
        }
      }
    }

    if (shape.stroke && left.length > count) {
      onCut?.();
    }
  }

  return left;
}

/** How much of each pixel of a page `area` covers. */
export function coverageOf({ contours }: ClipArea, width: number, height: number): SvgCoverage {
  const [columns, rows] = [Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height))];
  const context = new OffscreenCanvas(columns, rows).getContext('2d')!;
  context.fill(new Path2D(outlineData(contours.map(({ start, curves }): Curves => ({ start, curves: curves.map(([out, into, end]) => [out, into, end]), closed: true })))));
  const { data } = context.getImageData(0, 0, columns, rows);
  return { left: 0, top: 0, width: columns, height: rows, coverage: Uint8Array.from({ length: columns * rows }, (_, index) => data[index * 4 + 3]!) };
}

function areaOf(contours: readonly Contour[]): ClipArea {
  const points = contours.flatMap(({ start, curves }) => [start, ...curves.flat()]);
  const box = points.reduce(
    ({ left, top, right, bottom }, { x, y }) => ({ left: Math.min(left, x), top: Math.min(top, y), right: Math.max(right, x), bottom: Math.max(bottom, y) }),
    { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  );
  const [only] = contours;
  const corners = only && contours.length === 1 && only.curves.length === 4 &&
    only.curves.every(([out, into, end], index) => isStraight(only.curves[index - 1]?.[2] ?? only.start, out, into, end));
  return corners ? { ...boxArea([only.start, ...only.curves.slice(0, 3).map(([, , end]) => end)]) } : { contours, box, isBox: false };
}

function isStraight(start: Point, out: Point, into: Point, end: Point) {
  const off = (point: Point) => Math.abs((point.x - start.x) * (end.y - start.y) - (point.y - start.y) * (end.x - start.x));
  return off(out) < 1e-9 && off(into) < 1e-9;
}

function cornersOf({ left, top, right, bottom }: ShapeBounds) {
  return boxArea([{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]).contours;
}

function curved({ start, curves }: Curves): Contour {
  return { start, curves };
}

type Point = { x: number; y: number };
