import { curvePoint, type Curve } from './bezier';
import type { Point } from './camera';
import { filledParts, placedLines, placedOutline, type VectorShape } from './vectorShapes';
import { createLineWidths, lineBand, stepsOf } from './vectorWidths';

/**
 * What a shape paints, as contours of straight sides to fill by the nonzero rule, no farther than `precision` document
 * pixels from its curves: its fills, bottom to top, and its line over all of them. `inset` as in {@link lineBand}.
 */
export type ShapeContours = { fills: { color: string; contours: Point[][] }[]; line?: { color: string; contours: Point[][] } };

export function shapeContours(shape: VectorShape, precision: number, inset?: number): ShapeContours {
  const { stroke } = shape;
  return {
    fills: filledParts(shape).map(({ fill, part }) => ({ color: fill, contours: placedOutline(part).map(({ start, curves }) => {
      let from = start;
      return [start, ...curves.flatMap(([out, into, to]) => {
        const curve: Curve = [from, out, into, to];
        from = to;
        return sides(curve, precision);
      })];
    }).filter((points) => points.length > 2) })),
    ...(stroke && { line: { color: stroke.color, contours: placedLines(shape).flatMap(({ parts, closed, widths = [] }) =>
      lineBand(parts, createLineWidths(parts, widths, closed), stroke.width / 2, closed, stroke, precision, inset)) } })
  };
}

/** The ends of the straight sides that stand for `curve`. */
function sides(curve: Curve, precision: number): Point[] {
  const [from, out, into, to] = curve;
  if (from.x === out.x && from.y === out.y && into.x === to.x && into.y === to.y) {
    return [to];
  }

  const steps = stepsOf(curve, 0, precision);
  return Array.from({ length: steps }, (_, step) => (step === steps - 1 ? to : curvePoint(curve, (step + 1) / steps)));
}
