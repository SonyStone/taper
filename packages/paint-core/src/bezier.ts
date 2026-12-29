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
  const count = points.length;
  // This runs thousands of times while an outline is dragged, so nothing in it makes objects.
  const [xs, ys] = [new Float64Array(count), new Float64Array(count)];
  points.forEach(({ x, y }, index) => {
    xs[index] = x;
    ys[index] = y;
  });
  const along = shares(xs, ys);
  const chord = distanceBetween(start, end);
  let pull = 0;
  let push = 0;
  const solve = () => {
    let [c00, c01, c11, x0, x1] = [0, 0, 0, 0, 0];
    const [square, across, back] = [out.x * out.x + out.y * out.y, out.x * into.x + out.y * into.y, into.x * into.x + into.y * into.y];
    for (let index = 0; index < count; index++) {
      const t = along[index]!;
      const s = 1 - t;
      const b1 = 3 * s * s * t;
      const b2 = 3 * s * t * t;
      const [first, second] = [s * s * s + b1, b2 + t * t * t];
      const x = xs[index]! - start.x * first - end.x * second;
      const y = ys[index]! - start.y * first - end.y * second;
      c00 += square * b1 * b1;
      c01 += across * b1 * b2;
      c11 += back * b2 * b2;
      x0 += (out.x * x + out.y * y) * b1;
      x1 += (into.x * x + into.y * y) * b2;
    }

    const determinant = c00 * c11 - c01 * c01;
    pull = determinant ? (x0 * c11 - x1 * c01) / determinant : 0;
    push = determinant ? (c00 * x1 - c01 * x0) / determinant : 0;
    // Points that say nothing about the pull, or ask for one backwards, get that of an even curve.
    if (!(pull > chord * 1e-6) || !(push > chord * 1e-6)) {
      pull = chord / 3;
      push = chord / 3;
    }
  };

  solve();
  for (let round = 0, change = 1; round < fitRounds && change > settled; round++) {
    // Each place along the curve moves by one step of Newton's method to where that is nearer to its point.
    const [p1x, p1y, p2x, p2y] = [start.x + out.x * pull, start.y + out.y * pull, end.x + into.x * push, end.y + into.y * push];
    change = 0;
    for (let index = 0; index < count; index++) {
      const t = along[index]!;
      const s = 1 - t;
      const w0 = s * s * s;
      const w1 = 3 * s * s * t;
      const w2 = 3 * s * t * t;
      const w3 = t * t * t;
      const offX = w0 * start.x + w1 * p1x + w2 * p2x + w3 * end.x - xs[index]!;
      const offY = w0 * start.y + w1 * p1y + w2 * p2y + w3 * end.y - ys[index]!;
      const slopeX = 3 * (s * s * (p1x - start.x) + 2 * s * t * (p2x - p1x) + t * t * (end.x - p2x));
      const slopeY = 3 * (s * s * (p1y - start.y) + 2 * s * t * (p2y - p1y) + t * t * (end.y - p2y));
      const bendX = 6 * (s * (p2x - 2 * p1x + start.x) + t * (end.x - 2 * p2x + p1x));
      const bendY = 6 * (s * (p2y - 2 * p1y + start.y) + t * (end.y - 2 * p2y + p1y));
      const steepness = slopeX * slopeX + slopeY * slopeY + offX * bendX + offY * bendY;
      if (steepness > 0) {
        const next = Math.min(1, Math.max(0, t - (offX * slopeX + offY * slopeY) / steepness));
        change = Math.max(change, Math.abs(next - t));
        along[index] = next;
      }
    }

    solve();
  }

  return [
    start, { x: start.x + out.x * pull, y: start.y + out.y * pull }, { x: end.x + into.x * push, y: end.y + into.y * push }, end
  ];
}

/** How far along the way through the points each of them lies, from 0 to 1. */
function shares(xs: Float64Array, ys: Float64Array): Float64Array {
  const lengths = new Float64Array(xs.length);
  for (let index = 1; index < xs.length; index++) {
    lengths[index] = lengths[index - 1]! + Math.hypot(xs[index]! - xs[index - 1]!, ys[index]! - ys[index - 1]!);
  }

  const whole = lengths.at(-1)! || 1;
  return lengths.map((length) => length / whole);
}

function mix(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function distanceBetween(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Places a curve is looked at before the nearest one is narrowed down. */
const searchSteps = 32;
/** Each round brings the curve nearer by a part of what is missing; it is well under a pixel after these. */
const fitRounds = 32;
/** A change of the places along a curve, as shares of it, after which no round brings it nearer. */
const settled = 1e-6;
