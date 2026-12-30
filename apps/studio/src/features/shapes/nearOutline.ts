import { nearestOnCurve, type Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { outlineBounds, placedOutline, type VectorShape } from '@taperpaint/core/vectorShapes';

/**
 * The place on the outlines of `shapes` that a point snaps to: the nearest of their corners and points within `reach`, or
 * else the nearest place on an outline within it; undefined where there is none.
 */
export function nearOutline(shapes: readonly VectorShape[], { x, y }: Point, reach: number): Point | undefined {
  let [corner, edge]: ({ point: Point; distance: number } | undefined)[] = [];
  const nearer = (best: typeof corner, point: Point, distance: number) => (distance <= reach && (!best || distance < best.distance) ? { point: { x: point.x, y: point.y }, distance } : best);
  for (const shape of shapes) {
    const { left, top, right, bottom } = outlineBounds(shape);
    if (x < left - reach || x > right + reach || y < top - reach || y > bottom + reach) {
      continue;
    }

    for (const { start, curves } of placedOutline(shape)) {
      let from = start;
      corner = nearer(corner, start, Math.hypot(start.x - x, start.y - y));
      for (const [out, into, to] of curves) {
        const curve: Curve = [from, out, into, to];
        from = to;
        corner = nearer(corner, to, Math.hypot(to.x - x, to.y - y));
        // A curve stays within the box of its points.
        const [xs, ys] = [curve.map((point) => point.x), curve.map((point) => point.y)];
        if (!corner && x >= Math.min(...xs) - reach && x <= Math.max(...xs) + reach && y >= Math.min(...ys) - reach && y <= Math.max(...ys) + reach) {
          const { point, distance } = nearestOnCurve(curve, { x, y });
          edge = nearer(edge, point, distance);
        }
      }
    }
  }

  return (corner ?? edge)?.point;
}
