import { curvePoint, fitCurve, isStraightCurve, nearestOnCurve, type Curve } from './bezier';
import type { Point } from './camera';
import type { Curves } from './vectorShapes';
import { alongCurve, type LineFinish, type LinePart } from './vectorWidths';

/**
 * The area of a line that is `half` wide on either side, as contours of curves to fill by the nonzero rule, no farther
 * than about `tolerance` from it. They lie over each other: the first goes along both sides, with its ends and bends as
 * `finish` says, and circles inside of it cover what the sides of a tight curve fold over. It is what `lineBand` gives in
 * straight pieces, for outlines that are kept and so should have few points.
 */
export function lineOutline(parts: readonly LinePart[], half: number, closed: boolean, finish: LineFinish, tolerance: number): Curves[] {
  const curves = parts.map(({ curve }) => curve).filter((curve) => curve.some(({ x, y }) => x !== curve[0].x || y !== curve[0].y));
  if (!curves.length) {
    return [];
  }

  const inset = 3 * tolerance;
  const circles: Curves[] = [];
  const circle = (center: Point, radius: number) => {
    if (radius > inset) {
      const start = { x: center.x + radius, y: center.y };
      circles.push({ start, curves: arc(center, start, 2 * Math.PI), closed: true });
    }
  };
  for (const curve of curves) {
    foldedPlaces(curve, half).forEach((t) => circle(curvePoint(curve, t), half - inset));
  }

  /** The edge on the left, or for `way` -1 on the right, all along the line. */
  const edge = (way: 1 | -1): Curves => {
    const off = half * way;
    const start = beside(curves[0]!, 0, off);
    const found: Curves['curves'] = [];
    curves.forEach((curve, index) => {
      if (index) {
        found.push(...bend(curves[index - 1]!, curve, way));
      }

      found.push(...offsetCurves(curve, off, tolerance));
    });
    if (closed) {
      found.push(...bend(curves.at(-1)!, curves[0]!, way));
    }

    return { start, curves: found, closed: true };
  };

  /** What goes around the bend from one curve to the next on one side; nothing where there is none. */
  function bend(from: Curve, to: Curve, way: 1 | -1): Curves['curves'] {
    const [before, after, point] = [alongCurve(from, 1), alongCurve(to, 0), to[0]];
    const turn = angleBetween(before, after);
    if (Math.abs(turn) < 1e-3) {
      return [];
    }

    const [start, end] = [beside(from, 1, half * way), beside(to, 0, half * way)];
    if (turn > 0 !== way > 0) {
      // The inner side goes through the point itself, so that what it folds over is not taken away.
      circle(point, half * (finish.join ? Math.cos(turn / 2) : 1) - inset);
      return [straight(start, point), straight(point, end)];
    }

    if (!finish.join) {
      return arc(point, start, turn);
    }

    const reach = 1 / Math.cos(turn / 2);
    if (finish.join === 'bevel' || reach > miterReach) {
      return [straight(start, end)];
    }

    const middle = { x: (start.x + end.x) / 2 - point.x, y: (start.y + end.y) / 2 - point.y };
    const tip = { x: point.x + middle.x * reach ** 2, y: point.y + middle.y * reach ** 2 };
    return [straight(start, tip), straight(tip, end)];
  }

  /** The end of the line at `point`, which `out` leads out of it, around from `from`. */
  const cap = (point: Point, out: Point, from: Point): Curves['curves'] => {
    const to = { x: 2 * point.x - from.x, y: 2 * point.y - from.y };
    if (!finish.cap) {
      return arc(point, from, Math.PI);
    }

    const ahead = ({ x, y }: Point) => ({ x: x + out.x * half, y: y + out.y * half });
    return finish.cap === 'square' ? [straight(from, ahead(from)), straight(ahead(from), ahead(to)), straight(ahead(to), to)] : [straight(from, to)];
  };

  const [left, right] = [edge(1), backwards(edge(-1))];
  if (closed) {
    return [left, right, ...circles];
  }

  const [first, last] = [curves[0]!, curves.at(-1)!];
  const [back, ahead] = [alongCurve(first, 0), alongCurve(last, 1)];
  const rightEnd = beside(first, 0, -half);
  return [{
    start: left.start, closed: true,
    curves: [...left.curves, ...cap(last[3], ahead, beside(last, 1, half)), ...right.curves, ...cap(first[0], { x: -back.x, y: -back.y }, rightEnd)]
  }, ...circles];
}

/** Curves that run beside `curve`, `off` to its left or for less than nothing to its right. */
function offsetCurves(curve: Curve, off: number, tolerance: number): Curves['curves'] {
  if (isStraightCurve(curve)) {
    return [straight(beside(curve, 0, off), beside(curve, 1, off))];
  }

  const found: Curves['curves'] = [];
  // Where the curve is tighter than `off` its side runs backwards, and turns around in a point.
  const turns = [0, ...turningPlaces(curve, off), 1];
  turns.slice(1).forEach((to, index) => {
    const from = turns[index]!;
    const way = runs(curve, (from + to) / 2, off) < 0 ? -1 : 1;
    const follow = (from: number, to: number, depth: number) => {
      const points = Array.from({ length: fitPoints + 1 }, (_, step) => beside(curve, from + ((to - from) * step) / fitPoints, off));
      const [out, into] = [alongCurve(curve, from), alongCurve(curve, to)];
      const fitted = fitCurve(points, { x: out.x * way, y: out.y * way }, { x: -into.x * way, y: -into.y * way });
      const strays = depth < maxDepth && [0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9].some((t) => {
        const point = curvePoint(fitted, t);
        return Math.min(...points.slice(1).map((end, step) => offSegment(point, points[step]!, end))) > tolerance + sagittaOf(points) &&
          Math.abs(nearestOnCurve(curve, point).distance - Math.abs(off)) > tolerance;
      });
      if (strays) {
        const middle = (from + to) / 2;
        follow(from, middle, depth + 1);
        follow(middle, to, depth + 1);
      } else {
        found.push([fitted[1], fitted[2], fitted[3]]);
      }
    };
    follow(from, to, 0);
  });
  return found;
}

/** The point beside `curve` at `t`, `off` to its left. */
function beside(curve: Curve, t: number, off: number): Point {
  const [{ x, y }, along] = [curvePoint(curve, t), alongCurve(curve, t)];
  return { x: x + along.y * off, y: y - along.x * off };
}

/** How fast the side `off` to the left of `curve` runs along with it at `t`; less than nothing where it runs backwards. */
function runs([p0, p1, p2, p3]: Curve, t: number, off: number): number {
  const s = 1 - t;
  const slope = (axis: 'x' | 'y') => 3 * (s * s * (p1[axis] - p0[axis]) + 2 * s * t * (p2[axis] - p1[axis]) + t * t * (p3[axis] - p2[axis]));
  const bend = (axis: 'x' | 'y') => 6 * (s * (p2[axis] - 2 * p1[axis] + p0[axis]) + t * (p3[axis] - 2 * p2[axis] + p1[axis]));
  const [x, y] = [slope('x'), slope('y')];
  const speed = Math.hypot(x, y);
  return speed ? speed + (off * (x * bend('y') - y * bend('x'))) / speed ** 2 : 0;
}

/** Where the side `off` to the left of `curve` begins to run the other way. */
function turningPlaces(curve: Curve, off: number): number[] {
  const steps = Array.from({ length: turnSteps }, (_, step) => (step + 0.5) / turnSteps);
  return steps.slice(1).flatMap((end, index) => {
    let [from, to] = [steps[index]!, end];
    const before = runs(curve, from, off) < 0;
    if (before === runs(curve, to, off) < 0) {
      return [];
    }

    for (let round = 0; round < 40; round++) {
      const middle = (from + to) / 2;
      if (runs(curve, middle, off) < 0 === before) {
        from = middle;
      } else {
        to = middle;
      }
    }

    return [(from + to) / 2];
  });
}

/** Places of `curve` where one of its sides runs backwards, close enough for circles there to cover what those fold over. */
function foldedPlaces(curve: Curve, half: number): number[] {
  if (isStraightCurve(curve)) {
    return [];
  }

  const places: number[] = [];
  let last: Point | undefined;
  for (let step = 0; step <= turnSteps; step++) {
    const t = step / turnSteps;
    const along = alongCurve(curve, t);
    if ([half, -half].some((off) => runs(curve, t, off) < 0) && (!last || Math.abs(angleBetween(last, along)) > 0.2)) {
      places.push(t);
      last = along;
    }
  }

  return places;
}

/** Curves on the circle around `center` from `start` on over `turn`. */
function arc(center: Point, start: Point, turn: number): Curves['curves'] {
  const count = Math.max(1, Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-9));
  const step = turn / count;
  const pull = (4 / 3) * Math.tan(step / 4);
  const at = (angle: number) => {
    const [cos, sin, x, y] = [Math.cos(angle), Math.sin(angle), start.x - center.x, start.y - center.y];
    return { x: x * cos - y * sin, y: x * sin + y * cos };
  };
  return Array.from({ length: count }, (_, index) => {
    const [from, to] = [at(index * step), at((index + 1) * step)];
    return [
      { x: center.x + from.x - from.y * pull, y: center.y + from.y + from.x * pull },
      { x: center.x + to.x + to.y * pull, y: center.y + to.y - to.x * pull }, { x: center.x + to.x, y: center.y + to.y }
    ];
  });
}

function backwards({ start, curves, closed }: Curves): Curves {
  const ends = [start, ...curves.map(([, , end]) => end)];
  return { start: ends.at(-1)!, closed, curves: curves.map(([out, into], index): [Point, Point, Point] => [into, out, ends[index]!]).reverse() };
}

function straight(from: Point, to: Point): [Point, Point, Point] {
  return [from, to, to];
}

/** From one unit vector to the next, in radians, more than nothing for a turn to the right with y down. */
function angleBetween(a: Point, b: Point) {
  return Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y);
}

/** How far a curve through `points` may lie from the straight lines between them. */
function sagittaOf(points: readonly Point[]) {
  return Math.max(...points.slice(2).map((after, index) => {
    const [before, at] = [points[index]!, points[index + 1]!];
    return Math.hypot(before.x - 2 * at.x + after.x, before.y - 2 * at.y + after.y) / 8;
  }));
}

function offSegment(point: Point, from: Point, to: Point): number {
  const [x, y] = [to.x - from.x, to.y - from.y];
  const share = Math.max(0, Math.min(1, ((point.x - from.x) * x + (point.y - from.y) * y) / (x * x + y * y || 1)));
  return Math.hypot(from.x + x * share - point.x, from.y + y * share - point.y);
}

/** How many times the width of the line a pointed join may be long. */
const miterReach = 4;
/** Points beside a curve that one beside it is fitted to. */
const fitPoints = 24;
/** Places a curve is looked at for where its sides turn around. */
const turnSteps = 64;
/** Halvings of a curve, after which what is left is shorter than any difference that shows. */
const maxDepth = 8;
