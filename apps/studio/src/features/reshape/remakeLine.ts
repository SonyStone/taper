import type { Point } from '@taperpaint/core/camera';
import { fitCurves } from '@taperpaint/core/pathFit';
import type { VectorNode } from '@taperpaint/core/vectorShapes';
import { movedStops } from '@taperpaint/core/vectorWidths';
import { isStraight, type PathLine } from '../pen';

/** A line some of whose curves go another way now. */
export type MovedLine = {
  line: PathLine;
  /** The points of each curve where they are now, from its start to its end. */
  curves: readonly (readonly Point[])[];
  /** Which curves are to be made anew; the points of the others are where they were. */
  goes: readonly boolean[];
  /** Whether the line has a bend at a point, which then stays a point of it. */
  isBend: (index: number) => boolean;
  /** The unit vector from an end of a curve, 0 or 1, into it. Where there is no bend, one leads on from the other. */
  along: (curve: number, end: 0 | 1) => Point;
  /** A point of the line where it is now, without handles. */
  node: (index: number) => VectorNode;
  /** Makes each curve anew by itself, so that a line of which little changed since is soon made again, but keeps all of its points. */
  rough?: { fit: typeof fitCurves };
};

/**
 * That line with as few points as follow it within `tolerance`: bends stay the points they are, and smooth points come
 * and go. What does not go another way is as it was, and widths stay where they were on it.
 */
export function remakeLine({ line, curves, goes, isBend, along, node, rough }: MovedLine, tolerance: number): PathLine {
  const count = curves.length;
  const { nodes, closed } = line;
  // A closed line is gone through from where nothing moves, or else from a bend, so that no curve goes over the start.
  const still = goes.indexOf(false);
  const first = !closed ? 0 : still >= 0 ? still : Math.max(0, nodes.findIndex((_, index) => isBend(index)));
  const result: VectorNode[] = [node(first)];
  /** For each of the old curves, where on the new ones a place of it is. */
  const places = new Map<number, (t: number) => number>();
  for (let step = 0; step < count;) {
    const curve = (first + step) % count;
    const end = (curve + 1) % nodes.length;
    if (!goes[curve]) {
      const base = result.length - 1;
      places.set(curve, (t) => base + t);
      const [{ out }, { in: into }] = [nodes[curve]!, nodes[end]!];
      result[base] = { ...result[base]!, ...(out && { out }) };
      result.push({ ...node(end), ...(into && { in: into }) });
      step++;
      continue;
    }

    const run = [curve];
    while (!rough && step + run.length < count && goes[(curve + run.length) % count] && !isBend((curve + run.length) % nodes.length)) {
      run.push((curve + run.length) % count);
    }

    step += run.length;
    const last = run.at(-1)!;
    const points = run.length === 1 ? curves[curve]! : run.flatMap((own, index) => curves[own]!.slice(index ? 1 : 0));
    const straight = run.length === 1 && isStraight(line, curve) && points.every((point) => offLine(point, points[0]!, points.at(-1)!) < tolerance / 4);
    const base = result.length - 1;
    const made = straight ? undefined : (rough?.fit ?? fitCurves)(points, along(curve, 0), along(last, 1), tolerance);
    const lengths = [0];
    points.slice(1).forEach((point, index) => lengths.push(lengths[index]! + away(points[index]!, point)));
    let offset = 0;
    for (const own of run) {
      const [start, steps] = [offset, curves[own]!.length - 1];
      offset += steps;
      places.set(own, (t) => {
        const at = Math.min(points.length - 1, start + t * steps);
        const length = lengths[Math.floor(at)]! + (lengths[Math.min(points.length - 1, Math.floor(at) + 1)]! - lengths[Math.floor(at)]!) * (at % 1);
        const parts = made ?? [{ from: 0, to: points.length - 1 }];
        const part = Math.max(0, parts.findIndex(({ to }) => at <= to));
        const { from, to } = parts[part]!;
        return base + part + Math.min(1, (length - lengths[from]!) / (lengths[to]! - lengths[from]! || 1));
      });
    }

    const stop = (last + 1) % nodes.length;
    if (!made) {
      result.push(node(stop));
      continue;
    }

    made.forEach(({ curve: [, out, into, to] }, index) => {
      result[result.length - 1] = { ...result.at(-1)!, out };
      result.push(index === made.length - 1 ? { ...node(stop), in: into } : { x: to.x, y: to.y, in: into, smooth: true });
    });
  }

  if (closed) {
    const { in: into } = result.pop()!;
    result[0] = { ...result[0]!, ...(into && { in: into }) };
  }

  return {
    closed, nodes: result,
    ...(line.widths && { widths: movedStops(line.widths, ({ at }) => {
      const curve = Math.min(count - 1, Math.floor(at));
      return places.get(curve)!(at - curve);
    }) })
  };
}

function offLine(point: Point, from: Point, to: Point): number {
  const length = away(from, to);
  return length ? Math.abs((point.x - from.x) * (to.y - from.y) - (point.y - from.y) * (to.x - from.x)) / length : away(point, from);
}

function away(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
