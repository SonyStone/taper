import type { Point } from '@taperpaint/core/camera';
import { lineOutline } from '@taperpaint/core/vectorLineOutline';
import type { Paint } from '@taperpaint/core/vectorPaint';
import { artAreas, filledParts, multiplyMatrix, outline, paintedLines, paintOf, placeShape, strokeBand, type VectorShape } from '@taperpaint/core/vectorShapes';
import { areaPath, bandArea, cutArea, lineOf, unitedArea, type Contour } from './combineShapes';

/** What of a shape becomes paths of its own: the letters of a text, or the line of any shape. */
export type Outlined = (typeof outlinedParts)[number];
export const outlinedParts = ['letters', 'line'] as const;

export function canOutline({ geometry, stroke }: VectorShape, what: Outlined): boolean {
  return what === 'line' ? stroke !== undefined && !stroke.brush : geometry.kind === 'text' && geometry.letters.length > 0;
}

/**
 * The shapes that take the place of `shape`, bottom to top, and look as it does. For `letters` that is a path for each
 * letter, which is no text any more. For `line` it is the shape without its line, unless it had only that, and over it
 * the area of the line as a filled path.
 */
export async function outlined(shape: VectorShape, what: Outlined): Promise<VectorShape[]> {
  return what === 'letters' ? letterPaths(shape) : lineArea(shape);
}

function letterPaths(shape: VectorShape): VectorShape[] {
  const { geometry, matrix, fill: _, ...look } = shape;
  if (geometry.kind !== 'text') {
    return [shape];
  }

  const fills = new Map<unknown, Paint>();
  for (const { fill, part } of filledParts(shape)) {
    if (part.geometry.kind === 'text') {
      part.geometry.letters.forEach((letter) => fills.set(letter, fill));
    }
  }

  return geometry.letters.flatMap((letter) => {
    const [, x, y] = letter;
    const origin = { x: x * geometry.size, y: y * geometry.size };
    const local = (point: Point): Point => ({ x: point.x - origin.x, y: point.y - origin.y });
    const subpaths = outline({ ...geometry, letters: [letter] }).map(({ start, curves }) => {
      let from = local(start);
      const contour: Contour = {
        start: from,
        curves: curves.map((curve) => {
          const [out, into, to] = curve.map(local) as [Point, Point, Point];
          const straight = onLine(from, to, out) && onLine(from, to, into);
          const next = straight ? [from, to, to] as const : [out, into, to] as const;
          from = to;
          return next;
        })
      };
      return lineOf(closing(contour));
    }).filter(({ nodes }) => nodes.length > 1);
    const fill = fills.get(letter);
    if (!subpaths.length || (!fill && !look.stroke)) {
      return [];
    }

    const own = multiplyMatrix(matrix, [1, 0, 0, 1, origin.x, origin.y]);
    const placed = placeShape({ id: crypto.randomUUID(), matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths } }, own);
    return [{ ...look, ...(fill && { fill }), id: placed.id, geometry: placed.geometry, matrix: placed.matrix }];
  });
}

async function lineArea({ stroke, ...shape }: VectorShape): Promise<VectorShape[]> {
  if (!stroke) {
    return [shape];
  }

  const whole = { ...shape, stroke };
  if (stroke.art) {
    return drawingArea(whole);
  }

  const band = strokeBand(whole);
  const varying = band && (await bandArea(band.band));
  const even = paintedLines(whole).filter(({ varies }) => !varies)
    .map(({ parts, closed }) => lineOutline(parts, stroke.width / 2, closed, stroke, Math.min(0.02, stroke.width / 200)));
  const area = await unitedArea([...even, ...(varying ? [outline(varying)] : [])]);
  if (!area) {
    return [whole];
  }

  const { opacity, soft } = shape;
  const own: VectorShape = { ...paintOf(shape), ...areaPath(area), id: crypto.randomUUID(), fill: stroke.color };
  if (shape.fill === undefined && !filledParts(shape).length) {
    return [own];
  }

  if (opacity === undefined && soft === undefined) {
    return [shape, own];
  }

  // One would show through the other, which they did not as one shape.
  if (shape.geometry.kind === 'text') {
    throw new Error('Make paths of these letters first: their line would show through them.');
  }

  const rest = await cutArea(shape, own);
  return rest ? [{ ...rest, id: shape.id }, own] : [own];
}

/** The areas of the drawing that the line of `shape` is made of, as paths over what else there is of it. */
function drawingArea({ stroke, ...shape }: VectorShape): VectorShape[] {
  const areas = artAreas({ ...shape, stroke });
  const under = filledParts(shape).length ? [shape] : [];
  if ((shape.opacity !== undefined || shape.soft !== undefined) && under.length + areas.length > 1) {
    throw new Error(`Give this shape ${shape.opacity !== undefined ? 'its full opacity' : 'sharp edges'} first: the parts of its line would show through each other.`);
  }

  return [...under, ...areas.map(({ fill, curves }): VectorShape => ({
    ...paintOf(shape), ...areaPath({ kind: 'path', subpaths: curves.map((contour) => lineOf(closing(contour))) }), id: crypto.randomUUID(), fill
  }))];
}

/** `contour` with a last curve that comes back to its start. */
function closing({ start, curves }: Contour): Contour {
  const end = curves.at(-1)?.[2];
  return !end || (Math.abs(end.x - start.x) < 1e-9 && Math.abs(end.y - start.y) < 1e-9) ? { start, curves } : { start, curves: [...curves, [end, start, start]] };
}

/** Whether `point` lies on the straight way from `from` to `to`, but for rounding. */
function onLine(from: Point, to: Point, point: Point): boolean {
  const [x, y] = [to.x - from.x, to.y - from.y];
  const length = Math.hypot(x, y);
  const along = (point.x - from.x) * x + (point.y - from.y) * y;
  return Math.abs((point.x - from.x) * y - (point.y - from.y) * x) <= 1e-6 * length * length && along >= 0 && along <= length * length;
}
