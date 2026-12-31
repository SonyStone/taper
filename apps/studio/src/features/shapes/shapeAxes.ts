import { curvePoint, isStraightCurve, type Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import {
  applyMatrix, invertMatrix, isMirrored, mirroredStops, multiplyMatrix, placedOutline, placedPaint, type ShapeMatrix, type VectorShape
} from '@taperpaint/core/vectorShapes';

/**
 * The angle that the box around `shapes` stands at: the one that more than half of them are turned by, quarter turns
 * apart, or else 0. So the box of shapes that were turned together stays along them, wherever they are opened.
 */
export function commonAxes(shapes: readonly VectorShape[]): number {
  const groups = new Map<number, number[]>();
  for (const shape of shapes) {
    const angle = axesOf(shape);
    if (angle !== undefined) {
      const key = Math.round(withinQuarter(angle) / sameAngle);
      groups.set(key, [...(groups.get(key) ?? []), angle]);
    }
  }

  const most = [...groups.values()].find((angles) => angles.length > shapes.length / 2);
  if (!most) {
    return 0;
  }

  // Of the quarter turns that most of these have, the one nearest to upright.
  const turns = [0, 1, -1, 2].map((quarters) => ({
    angle: withinQuarter(most[0]!) + quarters * quarter,
    count: most.filter((angle) => Math.cos(angle - withinQuarter(most[0]!) - quarters * quarter) > 0.9).length
  }));
  return turns.reduce((best, turn) => (turn.count > best.count ? turn : best)).angle;
}

/** The angle of the smallest box that holds `shapes`, up to an eighth of a turn; 0 where an upright one is as good. */
export function fittingAxes(shapes: readonly VectorShape[]): number {
  const around = hull(shapes.flatMap(pointsOf));
  const size = (angle: number) => {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const [along, across] = [around.map(({ x, y }) => x * cos + y * sin), around.map(({ x, y }) => y * cos - x * sin)];
    return (Math.max(...along) - Math.min(...along)) * (Math.max(...across) - Math.min(...across));
  };
  // One side of the smallest box lies on a side of the hull.
  const best = around.map((point, index) => {
    const next = around[(index + 1) % around.length]!;
    return withinQuarter(Math.atan2(next.y - point.y, next.x - point.x));
  }).reduce((best, angle) => {
    const own = size(angle);
    return own < best.size ? { angle, size: own } : best;
  }, { angle: 0, size: size(0) });
  return best.size < size(0) * noticeable ? best.angle : 0;
}

/** Whether `shape` can have other axes and look the same: boxes, circles and text are what they are along their own. */
export function hasFreeAxes({ geometry }: VectorShape): boolean {
  return geometry.kind === 'path';
}

/** `shape` turned by `angle` in its placement and back in its outline, so that it looks the same and its box is turned. */
export function withAxes(shape: VectorShape, angle: number): VectorShape {
  const { geometry, matrix } = shape;
  if (geometry.kind !== 'path') {
    return shape;
  }

  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const placed: ShapeMatrix = [cos, sin, -sin, cos, matrix[4], matrix[5]];
  const by = multiplyMatrix(invertMatrix(placed)!, matrix);
  const move = ({ x, y }: Point) => applyMatrix(by, { x, y });
  return {
    // The new placement is never mirrored, and a mirror has the left of a line on its right.
    ...placedPaint(shape), id: shape.id, matrix: placed,
    geometry: {
      kind: 'path',
      subpaths: geometry.subpaths.map(({ nodes, widths, ...line }) => ({
        ...line, ...(widths && { widths: isMirrored(matrix) ? mirroredStops(widths) : widths }),
        nodes: nodes.map((node) => ({ ...node, ...move(node), ...(node.in && { in: move(node.in) }), ...(node.out && { out: move(node.out) }) }))
      }))
    }
  };
}

/** The angle `shape` is turned by; undefined for one that is skewed or flat, whose sides stand at no right angle. */
function axesOf({ matrix }: VectorShape): number | undefined {
  const [a, b, c, d] = matrix;
  const [wide, high] = [Math.hypot(a, b), Math.hypot(c, d)];
  if (!wide || !high || Math.abs(a * c + b * d) > sameAngle * wide * high) {
    return undefined;
  }

  return isMirrored(matrix) ? Math.atan2(-b, -a) : Math.atan2(b, a);
}

/** `angle` less the quarter turns that bring it nearest to 0. */
function withinQuarter(angle: number): number {
  return angle - Math.round(angle / quarter) * quarter;
}

/** Points of the outline of `shape` on the drawing, close enough for the box around it. */
function pointsOf(shape: VectorShape): Point[] {
  return placedOutline(shape).flatMap(({ start, curves }) => {
    let from = start;
    return [start, ...curves.flatMap(([out, into, to]) => {
      const curve: Curve = [from, out, into, to];
      from = to;
      return isStraightCurve(curve) ? [to] : Array.from({ length: curveSteps }, (_, step) => curvePoint(curve, (step + 1) / curveSteps));
    })];
  });
}

/** The corners of the smallest convex outline around `points`, by Andrew's monotone chain. */
function hull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (ordered: readonly Point[]) => {
    const chain: Point[] = [];
    for (const point of ordered) {
      while (chain.length > 1 && turn(chain.at(-2)!, chain.at(-1)!, point) <= 0) {
        chain.pop();
      }

      chain.push(point);
    }

    return chain.slice(0, -1);
  };
  const around = [...half(sorted), ...half(sorted.toReversed())];
  return around.length ? around : sorted.slice(0, 1);
}

function turn(a: Point, b: Point, c: Point) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

const quarter = Math.PI / 2;
/** Radians that are left of an angle by calculating with it. */
const sameAngle = 1e-5;
/** How much of the upright box a turned one is at most: a circle of straight pieces has boxes that differ by less. */
const noticeable = 0.99;
const curveSteps = 16;
