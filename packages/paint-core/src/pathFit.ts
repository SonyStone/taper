import { curvePoint, fitCurve, type Curve } from './bezier';
import type { Point } from './camera';
import type { VectorNode } from './vectorShapes';

/**
 * The few points of a path that goes where a hand drew `stroke`, no farther than `tolerance` from it: smooth ones along
 * its course, and corners where the hand turned sharply. A side drawn straight from one corner to the next is straight.
 * `closed` leads the path back to its start, smoothly if the hand did. A stroke that stays within `tolerance` of its
 * start has one point.
 */
export function fitPath(stroke: readonly Point[], tolerance: number, closed = false): VectorNode[] {
  const drawn = evenly(stroke, tolerance / 2);
  if (drawn.length < 3) {
    return drawn.map(({ x, y }) => ({ x, y }));
  }

  // A closed stroke starts where it is safe to, so that nothing special happens at its ends.
  const points = closed ? evenly([...drawn, drawn[0]!], tolerance / 2) : drawn;
  const corners = cornersOf(points, closed);
  const last = points.length - 1;
  const joined = closed && !corners.includes(0);
  const breaks = [0, ...corners.filter((index) => index > 0 && index < last), last];
  const through = joined ? unit(minus(points[Math.min(reach, last)]!, points.at(-1 - Math.min(reach, last))!)) : undefined;
  const nodes: VectorNode[] = [place(points[0]!)];
  breaks.slice(1).forEach((to, index) => {
    const part = points.slice(breaks[index]!, to + 1);
    const out = (index === 0 && through) || direction(part, 0, 1);
    const into = (index === breaks.length - 2 && through && { x: -through.x, y: -through.y }) || direction(part, part.length - 1, -1);
    if (!(joined && breaks.length === 2) && part.every((point) => offLine(point, part[0]!, part.at(-1)!) <= tolerance)) {
      nodes.push(place(part.at(-1)!));
      return;
    }

    const curves = fitCurves(part, out, into, tolerance);
    curves.forEach(({ curve }, step) => {
      nodes[nodes.length - 1] = { ...nodes.at(-1)!, out: curve[1] };
      nodes.push({ ...place(curve[3]), in: curve[2], ...(step < curves.length - 1 && { smooth: true }) });
    });
  });
  if (!closed) {
    return nodes;
  }

  const { in: into } = nodes.pop()!;
  nodes[0] = { ...nodes[0]!, ...(into && { in: into }), ...(joined && into && nodes[0]!.out && { smooth: true }) };
  return nodes;
}

/**
 * Curves one after another, without a bend between them, that go along `points` no farther than `tolerance` from them,
 * each as long as one can be. The first leaves along `out` and the last arrives from along `into`, unit vectors that
 * point from the ends into the curves. `from` and `to` are the points each curve goes between, which lie about evenly.
 */
export function fitCurves(points: readonly Point[], out: Point, into: Point, tolerance: number): FittedCurve[] {
  const curves = halved(points, out, into, tolerance, 0);
  // Halving where a curve is farthest off often leaves two that one could do for after all.
  for (let index = 0; index < curves.length - 1;) {
    const [a, b] = [curves[index]!, curves[index + 1]!];
    const both = points.slice(a.from, b.to + 1);
    const curve = fitCurve(thinned(both), unit(minus(a.curve[1], a.curve[0])) ?? out, unit(minus(b.curve[2], b.curve[3])) ?? into);
    if (farthest(both, curve).distance <= tolerance && !strays(curve, both)) {
      curves.splice(index, 2, { curve, from: a.from, to: b.to });
      index = Math.max(0, index - 1);
    } else {
      index++;
    }
  }

  return curves;
}

export type FittedCurve = { curve: Curve; from: number; to: number };

function halved(points: readonly Point[], out: Point, into: Point, tolerance: number, start: number): FittedCurve[] {
  let index = points.length >> 1;
  // One curve hardly goes along so many points, and where it does the parts of it are made one again.
  if (points.length <= mostAtOnce) {
    const curve = fitCurve(thinned(points), out, into);
    const { index: worst, distance } = farthest(points, curve);
    if (points.length < 4 || (distance <= tolerance && !strays(curve, points))) {
      return [{ curve, from: start, to: start + points.length - 1 }];
    }

    index = worst;
  }

  // The two parts go on into each other through the point that was missed most.
  const at = Math.min(points.length - 2, Math.max(1, index));
  const on = unit(minus(points[Math.min(points.length - 1, at + reach)]!, points[Math.max(0, at - reach)]!)) ?? direction(points, at, 1);
  return [
    ...halved(points.slice(0, at + 1), out, { x: -on.x, y: -on.y }, tolerance, start),
    ...halved(points.slice(at), on, into, tolerance, start + at)
  ];
}

/** The point farthest from `curve`, which they go along: each is looked for from where the one before it was found. */
function farthest(points: readonly Point[], curve: Curve): { index: number; distance: number } {
  const way = Array.from({ length: waySteps + 1 }, (_, step) => curvePoint(curve, step / waySteps));
  const worst = { index: points.length >> 1, distance: 0 };
  let near = 0;
  points.forEach((point, index) => {
    let distance = Infinity;
    for (let step = near; step < Math.min(waySteps, near + 12); step++) {
      const off = offSegment(point, way[step]!, way[step + 1]!);
      if (off < distance) {
        [distance, near] = [off, step];
      }
    }

    if (distance > worst.distance) {
      [worst.index, worst.distance] = [index, distance];
    }
  });
  return worst;
}

/** At most as many of `points` as say all about one curve, its ends among them. */
function thinned(points: readonly Point[]): readonly Point[] {
  const most = 96;
  return points.length <= most ? points : Array.from({ length: most }, (_, index) => points[Math.round((index / (most - 1)) * (points.length - 1))]!);
}

/** Whether `curve` makes a loop or a bulge between the points, all of which may lie on it all the same. */
function strays(curve: Curve, points: readonly Point[]): boolean {
  const steps = Array.from({ length: 17 }, (_, step) => curvePoint(curve, step / 16));
  return lengthOf(steps) > lengthOf(points) * 1.2;
}

/** Places where the hand turned by more than a smooth line does within a few steps, each at the sharpest of them. */
function cornersOf(points: readonly Point[], closed: boolean): number[] {
  const last = points.length - 1;
  const at = (index: number) => (closed ? points[((index % last) + last) % last]! : points[index]);
  const turn = points.map((point, index) => {
    const [before, after] = [at(index - reach), at(index + reach)];
    const [a, b] = [before && unit(minus(point, before)), after && unit(minus(after, point))];
    return a && b ? Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y))) : 0;
  });
  return turn.flatMap((angle, index) => {
    if (angle < sharp || (closed && index === last)) {
      return [];
    }

    const around = Array.from({ length: 2 * reach + 1 }, (_, step) => index - reach + step)
      .map((other) => (closed ? ((other % last) + last) % last : other)).filter((other) => other >= 0 && other <= last && other !== index);
    return around.every((other) => turn[other]! < angle || (turn[other] === angle && other > index)) ? [index] : [];
  });
}

/** `stroke` as points `step` apart along it, its first and last point among them. */
function evenly(stroke: readonly Point[], step: number): Point[] {
  const [first] = stroke;
  if (!first) {
    return [];
  }

  const even = [place(first)];
  let left = step;
  let from: Point = first;
  for (const to of stroke.slice(1)) {
    let length = Math.hypot(to.x - from.x, to.y - from.y);
    while (length >= left) {
      const share = left / length;
      from = { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
      even.push(from);
      length -= left;
      left = step;
    }

    left -= length;
    from = to;
  }

  const end = stroke.at(-1)!;
  // The end takes the place of a point just before it.
  if (even.length > 1 && Math.hypot(end.x - even.at(-1)!.x, end.y - even.at(-1)!.y) < step / 2) {
    even[even.length - 1] = place(end);
  } else if (end.x !== even.at(-1)!.x || end.y !== even.at(-1)!.y) {
    even.push(place(end));
  }

  return even;
}

/** The unit vector along `points` from the one at `index`, `way` being 1 or -1. */
function direction(points: readonly Point[], index: number, way: 1 | -1): Point {
  for (let step = Math.min(reach, points.length - 1); step > 0; step--) {
    const to = points[index + step * way];
    const found = to && unit(minus(to, points[index]!));
    if (found) {
      return found;
    }
  }

  return { x: way, y: 0 };
}

function offLine(point: Point, from: Point, to: Point): number {
  const along = unit(minus(to, from));
  const off = minus(point, from);
  return along ? Math.abs(off.x * along.y - off.y * along.x) : Math.hypot(off.x, off.y);
}

function offSegment(point: Point, from: Point, to: Point): number {
  const [x, y] = [to.x - from.x, to.y - from.y];
  const share = Math.max(0, Math.min(1, ((point.x - from.x) * x + (point.y - from.y) * y) / (x * x + y * y || 1)));
  return Math.hypot(from.x + x * share - point.x, from.y + y * share - point.y);
}

function lengthOf(points: readonly Point[]) {
  return points.slice(1).reduce((length, point, index) => length + Math.hypot(point.x - points[index]!.x, point.y - points[index]!.y), 0);
}

function unit({ x, y }: Point): Point | undefined {
  const length = Math.hypot(x, y);
  return length > 1e-9 ? { x: x / length, y: y / length } : undefined;
}

function minus(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}

function place({ x, y }: Point): Point {
  return { x, y };
}

/** Steps to either side over which the direction of a stroke is taken, so that a shaking hand makes no corners. */
const reach = 6;
/** Points that are tried as one curve at first. */
const mostAtOnce = 400;
/** Straight lines that a curve is taken for when points are held against it. */
const waySteps = 64;
/** The turn over that way that is a corner, in radians. */
const sharp = (55 * Math.PI) / 180;
