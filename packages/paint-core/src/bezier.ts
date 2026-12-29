import type { Point } from './camera';

/** A cubic Bézier curve: its start, the two points that pull it, and its end. */
export type Curve = readonly [start: Point, out: Point, into: Point, end: Point];

/** The point of a curve at `t`, 0 at its start and 1 at its end. */
export function curvePoint([p0, p1, p2, p3]: Curve, t: number): Point {
  const s = 1 - t;
  const [w0, w1, w2, w3] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
  return { x: w0 * p0.x + w1 * p1.x + w2 * p2.x + w3 * p3.x, y: w0 * p0.y + w1 * p1.y + w2 * p2.y + w3 * p3.y };
}

/** Whether `curve` is a straight line, its handles on its ends. */
export function isStraightCurve([start, out, into, end]: Curve): boolean {
  return start.x === out.x && start.y === out.y && into.x === end.x && into.y === end.y;
}

/** `curve`, or for a straight line one whose `t` is the share of its length. */
export function evenedCurve(curve: Curve): Curve {
  const [start, , , end] = curve;
  return isStraightCurve(curve) ? [start, mix(start, end, 1 / 3), mix(start, end, 2 / 3), end] : curve;
}

/** The two curves that are the parts of `curve` before and after `t`. */
export function splitCurve([p0, p1, p2, p3]: Curve, t: number): [Curve, Curve] {
  const [a, b, c] = [mix(p0, p1, t), mix(p1, p2, t), mix(p2, p3, t)];
  const [d, e] = [mix(a, b, t), mix(b, c, t)];
  const middle = mix(d, e, t);
  return [[p0, a, d, middle], [middle, e, c, p3]];
}

/** Where on `curve` the point nearest to `to` is, and how far from it. */
export function nearestOnCurve(curve: Curve, to: Point): { t: number; point: Point; distance: number } {
  const off = (t: number) => distanceBetween(curvePoint(curve, t), to);
  let best = 0;
  for (let step = 1; step <= searchSteps; step++) {
    if (off(step / searchSteps) < off(best)) {
      best = step / searchSteps;
    }
  }

  // Around the nearest of the steps the distance has one valley, which is narrowed from both sides.
  let [from, until] = [Math.max(0, best - 1 / searchSteps), Math.min(1, best + 1 / searchSteps)];
  for (let round = 0; round < 40; round++) {
    const [a, b] = [from + (until - from) / 3, until - (until - from) / 3];
    if (off(a) <= off(b)) {
      until = b;
    } else {
      from = a;
    }
  }

  const middle = (from + until) / 2;
  // An end of the curve is met exactly.
  const t = [0, 1, best].reduce((nearest, other) => (off(other) <= off(nearest) ? other : nearest), middle);
  return { t, point: curvePoint(curve, t), distance: off(t) };
}

/**
 * The one curve that goes nearest to `points`, from the first of them to the last. It leaves its start along `out` and
 * reaches its end from along `into`, both unit vectors that point from the end into the curve: only how far its points
 * pull is free. After Philip J. Schneider's "An Algorithm for Automatically Fitting Digitized Curves" (1990).
 */
export function fitCurve(points: readonly Point[], out: Point, into: Point): Curve {
  const [start, end] = [points[0]!, points.at(-1)!];
  let along = shares(points);
  let curve = leastSquares(points, along, out, into);
  for (let round = 0; round < fitRounds; round++) {
    along = along.map((t, index) => nearer(curve, points[index]!, t));
    curve = leastSquares(points, along, out, into);
  }

  return [start, curve[1], curve[2], end];
}

/** How far along the way through `points` each of them lies, from 0 to 1. */
function shares(points: readonly Point[]): number[] {
  const lengths = [0];
  for (let index = 1; index < points.length; index++) {
    lengths.push(lengths[index - 1]! + distanceBetween(points[index - 1]!, points[index]!));
  }

  const whole = lengths.at(-1)! || 1;
  return lengths.map((length) => length / whole);
}

function leastSquares(points: readonly Point[], along: readonly number[], out: Point, into: Point): Curve {
  const [start, end] = [points[0]!, points.at(-1)!];
  let [c00, c01, c11, x0, x1] = [0, 0, 0, 0, 0];
  points.forEach((point, index) => {
    const t = along[index]!;
    const s = 1 - t;
    const [b0, b1, b2, b3] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    const [a0, a1] = [{ x: out.x * b1, y: out.y * b1 }, { x: into.x * b2, y: into.y * b2 }];
    const rest = {
      x: point.x - start.x * (b0 + b1) - end.x * (b2 + b3),
      y: point.y - start.y * (b0 + b1) - end.y * (b2 + b3)
    };
    c00 += dot(a0, a0);
    c01 += dot(a0, a1);
    c11 += dot(a1, a1);
    x0 += dot(a0, rest);
    x1 += dot(a1, rest);
  });
  const determinant = c00 * c11 - c01 * c01;
  const chord = distanceBetween(start, end);
  let [pull, push] = determinant ? [(x0 * c11 - x1 * c01) / determinant, (c00 * x1 - c01 * x0) / determinant] : [0, 0];
  // Points that say nothing about the pull, or ask for one backwards, get that of an even curve.
  if (!(pull > chord * 1e-6) || !(push > chord * 1e-6)) {
    [pull, push] = [chord / 3, chord / 3];
  }

  return [
    start, { x: start.x + out.x * pull, y: start.y + out.y * pull }, { x: end.x + into.x * push, y: end.y + into.y * push }, end
  ];
}

/** `t` moved by one step of Newton's method to where `curve` is nearer to `point`. */
function nearer(curve: Curve, point: Point, t: number): number {
  const [p0, p1, p2, p3] = curve;
  const s = 1 - t;
  const at = curvePoint(curve, t);
  const slope = (axis: 'x' | 'y') =>
    3 * (s * s * (p1[axis] - p0[axis]) + 2 * s * t * (p2[axis] - p1[axis]) + t * t * (p3[axis] - p2[axis]));
  const bend = (axis: 'x' | 'y') => 6 * (s * (p2[axis] - 2 * p1[axis] + p0[axis]) + t * (p3[axis] - 2 * p2[axis] + p1[axis]));
  const off = { x: at.x - point.x, y: at.y - point.y };
  const [first, second] = [{ x: slope('x'), y: slope('y') }, { x: bend('x'), y: bend('y') }];
  const steepness = dot(first, first) + dot(off, second);
  return steepness > 0 ? Math.min(1, Math.max(0, t - dot(off, first) / steepness)) : t;
}

function mix(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function dot(a: Point, b: Point) {
  return a.x * b.x + a.y * b.y;
}

function distanceBetween(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Places a curve is looked at before the nearest one is narrowed down. */
const searchSteps = 32;
/** Each round brings the curve nearer by a part of what is missing; it is well under a pixel after these. */
const fitRounds = 32;
