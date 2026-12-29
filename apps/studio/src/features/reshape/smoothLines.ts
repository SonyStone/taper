import type { Point } from '@taperpaint/core/camera';
import { fitCurves } from '@taperpaint/core/pathFit';
import { alongCurve } from '@taperpaint/core/vectorWidths';
import { evenCurve } from '../pen';
import type { Push, SampledLine } from './pushLines';
import { remakeLine } from './remakeLine';
import type { Rub } from './rubLines';

/**
 * Smooths a line where it is rubbed: dents, bumps and bends that are small next to the brush go bit by bit, and what is
 * larger, such as the round of a circle, stays as it is. The ends of an open line stay where they are.
 */
export function smoothedLine({ line, curves }: SampledLine): Rub {
  const { closed, nodes } = line;
  // Every point once, though each end of a curve is the start of the next.
  const points = [...curves.flatMap((own) => own.slice(0, -1)), ...(closed ? [] : [curves.at(-1)!.at(-1)!])];
  const starts = curves.map((_, index) => curves.slice(0, index).reduce((sum, own) => sum + own.length - 1, 0));
  const moved = new Set<number>();
  const count = points.length;
  const at = (index: number) => (closed ? ((index % count) + count) % count : index);
  const place = (curve: number, step: number) => at(starts[curve]! + step);
  /** The points of each curve where they are, a new list only for one that changed. */
  const own: Point[][] = curves.map((before) => [...before]);
  const known = (index: number) => closed || (index >= 0 && index < count);

  return {
    dab({ center, radius }: Push) {
      const reach = radius * width;
      const near = (point: Point, by: number) => Math.hypot(point.x - center.x, point.y - center.y) < by;
      const even = (from: readonly Point[], within: number) => from.map((point, index) => (near(points[index]!, within) ? around(from, index, reach) : point));
      const once = even(points, radius + 2 * reach);
      const twice = even(once, radius);
      const next = points.map((point, index) => {
        const share = ((point.x - center.x) ** 2 + (point.y - center.y) ** 2) / radius ** 2;
        if (share >= 1 || (!closed && (index === 0 || index === count - 1))) {
          return point;
        }

        const weight = strength * (1 - share) ** 2;
        // What one evening out takes off the round of a larger curve, the second one shows, and it is put back.
        const to = (axis: 'x' | 'y') => point[axis] + weight * (2 * once[index]![axis] - twice[index]![axis] - point[axis]);
        moved.add(index);
        return { x: to('x'), y: to('y') };
      });
      const changed = next.map((point, index) => point !== points[index]);
      next.forEach((point, index) => { points[index] = point; });
      own.forEach((before, curve) => {
        if (before.some((_, step) => changed[place(curve, step)])) {
          own[curve] = before.map((_, step) => points[place(curve, step)]!);
        }
      });
    },
    touched: () => moved.size > 0,
    result(tolerance: number, rough = false) {
      const goes = own.map((_, curve) => curves[curve]!.some((_, step) => moved.has(place(curve, step))));
      const isBend = (index: number) => {
        if (nodes[index]!.smooth) {
          return false;
        }

        const [before, after] = [closed ? (index + curves.length - 1) % curves.length : index - 1, index];
        if (!own[before] || !own[after] || !moved.has(place(before, own[before].length - 1))) {
          return true;
        }

        const [a, b] = [into(own[before], 1), into(own[after], 0)];
        // One comes in where the other goes out.
        return -(a.x * b.x + a.y * b.y) < Math.cos(bend);
      };
      return remakeLine({
        line, curves: own, goes, isBend, ...(rough && { rough: { fit } }),
        along(curve, end) {
          const index = (curve + end) % nodes.length;
          if (!moved.has(place(curve, end ? own[curve]!.length - 1 : 0))) {
            const way = alongCurve(evenCurve(line, curve), end);
            return end ? { x: -way.x, y: -way.y } : way;
          }

          if (isBend(index)) {
            return into(own[curve]!, end);
          }

          const here = place(curve, end ? own[curve]!.length - 1 : 0);
          const [a, b] = [points[at(here - 1)]!, points[at(here + 1)]!];
          const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          const sign = end ? -1 : 1;
          return { x: (sign * (b.x - a.x)) / length, y: (sign * (b.y - a.y)) / length };
        },
        node(index) {
          const { in: _, out: __, smooth, corner, ...rest } = nodes[index]!;
          const here = index < curves.length ? place(index, 0) : count - 1;
          const bends = isBend(index);
          return {
            ...rest, x: points[here]!.x, y: points[here]!.y,
            ...(corner && bends && { corner }), ...((smooth || (!bends && moved.has(here))) && { smooth: true })
          };
        }
      }, tolerance);
    }
  };

  /** The middle of the line around one of its points, `reach` to both sides and less at an end. */
  function around(from: readonly Point[], index: number, reach: number): Point {
    let room = 2 * reach;
    if (!closed) {
      room = Math.min(room, along(from, index, -1, room), along(from, index, 1, room));
    }

    if (!(room > 0)) {
      return from[index]!;
    }

    const spread = room / 2;
    const sum = { x: 0, y: 0, weight: 0 };
    for (const way of [-1, 1]) {
      let [length, last] = [0, from[index]!];
      for (let step = 1; step < count && known(index + step * way); step++) {
        const point = from[at(index + step * way)]!;
        const run = Math.hypot(point.x - last.x, point.y - last.y);
        const middle = length + run / 2;
        length += run;
        if (middle > room) {
          break;
        }

        // Each stretch counts by its length: some curves have more points than others.
        const weight = run * Math.exp(-0.5 * (middle / spread) ** 2);
        sum.x += ((point.x + last.x) / 2) * weight;
        sum.y += ((point.y + last.y) / 2) * weight;
        sum.weight += weight;
        last = point;
      }
    }

    return sum.weight ? { x: sum.x / sum.weight, y: sum.y / sum.weight } : from[index]!;
  }

  /** How far the end of the line is one way, up to `most`. */
  function along(from: readonly Point[], index: number, way: 1 | -1, most: number): number {
    let length = 0;
    for (let step = index; known(step + way) && length < most; step += way) {
      length += Math.hypot(from[step + way]!.x - from[step]!.x, from[step + way]!.y - from[step]!.y);
    }

    return Math.min(length, most);
  }
}

/** The curves through the same points, known as long as those are. */
const fitted = new WeakMap<readonly Point[], { out: Point; into: Point; curves: ReturnType<typeof fitCurves> }>();
const fit: typeof fitCurves = (points, out, into, tolerance) => {
  const known = fitted.get(points);
  if (known && known.out.x === out.x && known.out.y === out.y && known.into.x === into.x && known.into.y === into.y) {
    return known.curves;
  }

  const curves = fitCurves(points, out, into, tolerance);
  fitted.set(points, { out, into, curves });
  return curves;
};

/** The unit vector from an end of a curve through `points` into it, as a parabola through the three there has it. */
function into(points: readonly Point[], end: 0 | 1): Point {
  const [a, b, c] = (end ? [points.at(-1), points.at(-2), points.at(-3)] : points) as [Point, Point, Point];
  const [x, y] = [4 * b.x - 3 * a.x - c.x, 4 * b.y - 3 * a.y - c.y];
  const length = Math.hypot(x, y) || 1;
  return { x: x / length, y: y / length };
}

/** How far to both sides a point is evened out with others, as a share of the brush. */
const width = 0.3;
/** How much of what is uneven one dab takes away in its middle. */
const strength = 0.5;
/** The turn, in radians, from which on a bend that is being smoothed is one still. */
const bend = (18 * Math.PI) / 180;
