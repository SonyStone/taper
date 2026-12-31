import { curvePoint, nearestOnCurve, type Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { paintOf, placedOutline, placedPaint, shapeAt, type Curves, type ShapePaint, type VectorShape } from '@taperpaint/core/vectorShapes';
import { isGradient, type Paint } from '@taperpaint/core/vectorPaint';
import type { loadGeometry } from '@taperpaint/geometry';
import { areaPath, lineOf, openLineOf } from '../shapes';

/** How an outline runs beside others. */
export type ParallelLook = {
  /**
   * How far from them, in pixels of the drawing: outwards, or for less than nothing inwards. An open line has it on its
   * left with y down, facing along it, or on its right.
   */
  distance: number;
  /** Corners stay pointed instead of becoming arcs. */
  pointed: boolean;
  /** It goes round open lines, instead of along one side of them. */
  around: boolean;
};

/** The edges of some shapes that outlines run beside. */
export type Edges = {
  /** Contours of all that the shapes cover together, to fill by the nonzero rule. */
  areas: readonly Contour[];
  /** Open lines, which hold nothing. */
  lines: readonly Contour[];
};

type Contour = Pick<Curves, 'start' | 'curves'>;
type Geometry = Awaited<ReturnType<typeof loadGeometry>>;

/** The edges of `shapes`. An open line counts for the area that it fills where its shape has a fill. */
export function edgesOf({ combine }: Geometry, shapes: readonly VectorShape[]): Edges {
  const all = shapes.flatMap((shape) => placedOutline(shape).map((contour) => ({ contour, open: !contour.closed && shape.fill === undefined })));
  return {
    areas: combine([all.filter(({ open }) => !open).map(({ contour }) => contour)], 'unite'),
    lines: all.filter(({ open }) => open).map(({ contour }) => contour).filter(({ curves }) => curves.length)
  };
}

/** The path beside `edges`, without a paint; undefined where there is no room for one. */
export function parallelPath({ offset, beside }: Geometry, { areas, lines }: Edges, { distance, pointed, around }: ParallelLook): Pick<VectorShape, 'geometry' | 'matrix'> | undefined {
  const how = { distance, pointed, tolerance };
  const closed = [
    ...(areas.length || (around && distance > 0) ? offset({ ...how, areas, lines: around && distance > 0 ? lines : [] }) : []),
    // Around a line there is only an outside.
    ...(around && distance < 0 && lines.length ? offset({ ...how, distance: -distance, lines }) : [])
  ];
  const open = around ? [] : lines.flatMap((line) => beside(line, how));
  const subpaths = [...closed.map(lineOf), ...open.map(openLineOf)];
  return subpaths.length ? areaPath({ kind: 'path', subpaths }) : undefined;
}

/** How far the path beside `edges` has to be from them to come through `point`. */
export function distanceAt({ areas, lines }: Edges, point: Point, around: boolean): number {
  const nearest = { distance: Infinity, sign: 1 };
  const look = (contours: readonly Contour[], sign: (curve: Curve, t: number, at: Point) => number) => {
    for (const { start, curves } of contours) {
      let from = start;
      for (const [out, into, to] of curves) {
        const curve: Curve = [from, out, into, to];
        from = to;
        if (farFrom(curve, point) < nearest.distance) {
          const { t, distance, point: at } = nearestOnCurve(curve, point);
          if (distance < nearest.distance) {
            Object.assign(nearest, { distance, sign: sign(curve, t, at) });
          }
        }
      }
    }
  };
  if (areas.length) {
    const area: VectorShape = { id: 'area', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: areas.map(lineOf) }, fill: '#000000' };
    const inside = shapeAt([area], point, 0) !== undefined;
    look(areas, () => (inside ? -1 : 1));
  }

  look(lines, (curve, t, at) => (around || rightOf(curve, t, at, point) <= 0 ? 1 : -1));
  return Number.isFinite(nearest.distance) ? nearest.distance * nearest.sign : 0;
}

/**
 * What the outline beside `shapes` is painted with: the line of the topmost that has one, or else a line in its fill.
 * `follows` says that it runs the way that line does, as beside an open one; an area or a line gone round has its outline
 * made anew, whichever way it was drawn or mirrored.
 */
export function parallelPaint(shapes: readonly VectorShape[], inwards: boolean, { colors, width, follows }: { colors: readonly string[]; width: number; follows: boolean }): ShapePaint {
  const lined = shapes.findLast(({ stroke }) => stroke);
  const { stroke, fill, ...paint } = (follows ? placedPaint : paintOf)(lined ?? shapes.at(-1)!);
  // Over the fill that it would be in, it is in another color.
  const color: Paint = inwards && typeof fill === 'string'
    ? (colors.find((color) => color.toLowerCase() !== fill.toLowerCase()) ?? fill)
    : isGradient(fill) ? fill.stops[0]!.color : (fill ?? colors[0]!);
  return { ...paint, stroke: stroke ? alongCourse(stroke) : { color, width } };
}

/** `stroke` for another line than the one that a pen drew: a brush paints it along its course. */
function alongCourse({ brush, ...stroke }: NonNullable<VectorShape['stroke']>): NonNullable<VectorShape['stroke']> {
  if (!brush) {
    return stroke;
  }

  const { trace: _, painted: __, ...look } = brush;
  return { ...stroke, brush: look };
}

/** At least how far `point` is from `curve`: it lies in the box around its points. */
function farFrom(curve: Curve, { x, y }: Point): number {
  const [xs, ys] = [curve.map((point) => point.x), curve.map((point) => point.y)];
  return Math.hypot(Math.max(0, Math.min(...xs) - x, x - Math.max(...xs)), Math.max(0, Math.min(...ys) - y, y - Math.max(...ys)));
}

/** More than nothing if `point` is on the right of `curve`, facing along it at `t`, which is at `at`. */
function rightOf(curve: Curve, t: number, at: Point, point: Point): number {
  const [before, after] = [curvePoint(curve, Math.max(0, t - 0.01)), curvePoint(curve, Math.min(1, t + 0.01))];
  return (after.x - before.x) * (point.y - at.y) - (after.y - before.y) * (point.x - at.x);
}

/** How far curves may be off, in pixels of the drawing. */
const tolerance = 0.02;
