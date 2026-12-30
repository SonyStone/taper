import { curvePoint, type Curve } from './bezier';
import type { Point } from './camera';
import type { Paint } from './vectorPaint';
import { artAreas, filledParts, paintedLines, placedOutline, type Curves, type VectorShape } from './vectorShapes';
import { lineBand } from './vectorWidths';

/**
 * What a shape paints, as contours of straight sides to fill by the nonzero rule, no farther than `precision` document
 * pixels from its curves: its fills, bottom to top, and its line over all of them. `inset` as in {@link lineBand}.
 */
export type ShapeContours = { fills: { color: Paint; contours: Point[][] }[]; line?: { color: Paint; contours: Point[][] } };

export function shapeContours(shape: VectorShape, precision: number, inset?: number): ShapeContours {
  const { stroke } = shape;
  const drawing = artAreas(shape).map(({ fill, curves }) => ({ color: fill, contours: contoursOf(curves, precision) }));
  // One area alone lets through together with the fill under it, as a line does.
  const [only, ...others] = drawing;
  const drawn = stroke?.art && only && !others.length ? only : undefined;
  return {
    fills: [
      ...filledParts(shape).map(({ fill, part }) => ({ color: fill, contours: contoursOf(placedOutline(part), precision) })),
      ...(drawn ? [] : drawing)
    ],
    ...(drawn && { line: drawn }),
    ...(stroke && !stroke.art && { line: { color: stroke.color, contours: paintedLines(shape).flatMap(({ parts, closed, along }) =>
      lineBand(parts, along, stroke.width / 2, closed, stroke, precision, inset)) } })
  };
}

/** The paints of what {@link shapeContours} gives, in the same order. */
export function shapePaints(shape: VectorShape): { fills: Paint[]; line?: Paint } {
  const { stroke } = shape;
  const drawing = artAreas(shape).map(({ fill }) => fill);
  const alone = drawing.length === 1;
  const line = stroke?.art ? (alone ? drawing[0] : undefined) : stroke?.color;
  return { fills: [...filledParts(shape).map(({ fill }) => fill), ...(alone ? [] : drawing)], ...(line !== undefined && { line }) };
}

function contoursOf(outline: readonly Curves[], precision: number): Point[][] {
  return outline.map(({ start, curves }) => {
    let from = start;
    return [start, ...curves.flatMap(([out, into, to]) => {
      const curve: Curve = [from, out, into, to];
      from = to;
      return sides(curve, precision);
    })];
  }).filter((points) => points.length > 2);
}

/** The ends of the straight sides that stand for `curve`. */
function sides(curve: Curve, precision: number): Point[] {
  const [from, out, into, to] = curve;
  if (from.x === out.x && from.y === out.y && into.x === to.x && into.y === to.y) {
    return [to];
  }

  // Between two points of a cubic curve a step apart it strays from the line through them by its second difference at most.
  const [a, b] = [Math.hypot(from.x - 2 * out.x + into.x, from.y - 2 * out.y + into.y), Math.hypot(out.x - 2 * into.x + to.x, out.y - 2 * into.y + to.y)];
  const steps = Math.max(1, Math.ceil(Math.sqrt((0.75 * Math.max(a, b)) / precision)));
  return Array.from({ length: steps }, (_, step) => (step === steps - 1 ? to : curvePoint(curve, (step + 1) / steps)));
}
