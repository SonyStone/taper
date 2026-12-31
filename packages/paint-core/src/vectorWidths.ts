import { curvePoint, evenedCurve, isStraightCurve, type Curve } from './bezier';
import type { Point } from './camera';

/**
 * How wide the line of a path is at one place of it: on its left and on its right, facing along it, as shares of half
 * the width of the stroke. `at` is the number of the curve and how far along that, 0 for the first point of the path.
 */
export type WidthStop = { at: number; left: number; right: number };
/** The sides of a line at a place, as {@link WidthStop} has them. */
export type Sides = Pick<WidthStop, 'left' | 'right'>;

/** A curve of an outline and the places of the line's own curves where it starts and ends, which corners take a part of. */
export type LinePart = { curve: Curve; from: number; to: number; /** It is a straight line, evenly paced. */ straight?: true };

/** `curve` as a part of a line, a straight one evenly paced, so that a share of it is one of its length. */
export function linePart(curve: Curve, from: number, to: number): LinePart {
  return { curve: evenedCurve(curve), from, to, ...(isStraightCurve(curve) && { straight: true }) };
}

/**
 * The width of a line at every place of it. Between two stops it goes evenly by the length of the line, without a bend
 * at a stop and never beyond the two; before the first and after the last one it stays, or goes around on a closed line.
 */
export function createLineWidths(parts: readonly LinePart[], stops: readonly WidthStop[], closed: boolean) {
  /** How long the line is up to places of it. */
  const ruler: { at: number; length: number }[] = [{ at: parts[0]?.from ?? 0, length: 0 }];
  for (const { curve, from, to, straight } of parts) {
    const steps = straight ? 1 : rulerSteps;
    for (let step = 1; step <= steps; step++) {
      const run = straight ? Math.hypot(curve[3].x - curve[0].x, curve[3].y - curve[0].y) : curveLength(curve, (step - 1) / steps, step / steps);
      ruler.push({ at: from + ((to - from) * step) / steps, length: ruler.at(-1)!.length + run });
    }
  }

  const whole = ruler.at(-1)!.length;
  const own = stops.map(({ at, left, right }) => ({ length: lengthAt(at), left, right }));
  const around = closed && own.length > 1
    ? [-1, 0, 1].flatMap((turn) => own.map((stop) => ({ ...stop, length: stop.length + turn * whole })))
    : own;
  const curves = { left: evenly(around, 'left'), right: evenly(around, 'right') };
  const sidesAt = (length: number): Sides => ({ left: curves.left(length), right: curves.right(length) });
  return {
    /** Whether the width changes on the way. */
    varies: stops.length > 1,
    /** The length of the whole line, and up to a place of it. */
    whole,
    lengthAt,
    /** The place that is `length` along the line. */
    placeAt(length: number): number {
      const [a, b] = between(ruler, (mark) => mark.length, length);
      return a.at + (b.at - a.at) * share(a.length, b.length, length);
    },
    sides: (at: number): Sides => sidesAt(lengthAt(at)),
    sidesAt
  };

  function lengthAt(at: number): number {
    // On a closed line the round of its first point begins before it, where the last curve is not yet at its end.
    const place = closed && at > ruler.at(-1)!.at ? at - Math.round(ruler.at(-1)!.at - ruler[0]!.at) : at;
    const [a, b] = between(ruler, (mark) => mark.at, place);
    return a.length + (b.length - a.length) * share(a.at, b.at, place);
  }
}

export type LineWidths = ReturnType<typeof createLineWidths>;

/** How a line looks where it ends and bends; round where it does not say. */
export type LineFinish = { cap?: 'butt' | 'square' | undefined; join?: 'miter' | 'bevel' | undefined };

/**
 * The area of a line, what a round pen of its width covers, as contours to fill by the nonzero rule. The first goes
 * along both sides, its ends and bends finished as `finish` says; circles inside of that cover what the sides of a tight
 * curve fold over, and stand out where the line gets thin so fast that a place before covers it. `half` is half the
 * width of its stroke. Straight pieces stand for curves, no farther off than about `precision`. The circles inside stay
 * `inset` away from the edge of the line, for painters that add up how much of a pixel each contour covers.
 */
export function lineBand(
  parts: readonly LinePart[], widths: LineWidths, half: number, closed: boolean, finish: LineFinish = {}, precision = 0.1, inset = precision * 8
): Point[][] {
  const [left, right, circles]: [Point[], Point[], Point[][]] = [[], [], []];
  let before: { along: Point; sides: Sides } | undefined;
  const round = (point: Point, along: Point, { left: l, right: r }: Sides, shrink = 0) => {
    const [x, y] = [along.y, -along.x];
    const radius = ((l + r) / 2) * half - shrink;
    if (radius > 0) {
      circles.push(circle({ x: point.x + (x * (l - r) * half) / 2, y: point.y + (y * (l - r) * half) / 2 }, radius, precision));
    }
  };
  /** Goes around a bend at `point`, whose outer side is on the left or on the right, from one direction to the next. */
  const bend = (point: Point, from: { along: Point; sides: Sides }, along: Point, sides: Sides) => {
    const cross = from.along.x * along.y - from.along.y * along.x;
    const turn = Math.atan2(cross, from.along.x * along.x + from.along.y * along.y);
    const [outer, inner, side, way] = turn > 0 ? [left, right, 'left', 1] as const : [right, left, 'right', -1] as const;
    // The inner side goes through the point itself, so that what it folds over is not taken away.
    inner.push(point);
    const radius = sides[side] * half;
    const start = Math.atan2(-from.along.x * way, from.along.y * way);
    if (finish.join === 'miter' && Math.cos(turn / 2) * miterReach >= 1) {
      const middle = start + turn / 2;
      outer.push({ x: point.x + (Math.cos(middle) * radius) / Math.cos(turn / 2), y: point.y + (Math.sin(middle) * radius) / Math.cos(turn / 2) });
    } else if (!finish.join) {
      outer.push(...arc(point, radius, start, turn, precision));
    }

    // Within a cut join there is only room for a smaller one.
    const room = finish.join ? Math.cos(turn / 2) : 1;
    round(
      point, from.along, { left: Math.min(from.sides.left, sides.left) * room, right: Math.min(from.sides.right, sides.right) * room }, inset
    );
  };
  /** Whether the line is cut off straight between part `index` and the one before it, or before the first part. */
  const cutBefore = (index: number) => {
    const [earlier, later] = [parts[index - 1] ?? (closed ? parts.at(-1) : undefined), parts[index] ?? (closed ? parts[0] : undefined)];
    return earlier && later ? !!finish.join && bends(alongCurve(earlier.curve, 1), alongCurve(later.curve, 0)) : !!finish.cap;
  };
  parts.forEach(({ curve, from, to, straight }, index) => {
    const cuts = [...(cutBefore(index) ? [curve[0]] : []), ...(cutBefore(index + 1) ? [curve[3]] : [])];
    const places = placesOn(curve, half, straight && !widths.varies, (t) => widths.sides(from + (to - from) * t), precision);
    const points = places.map(({ t }) => curvePoint(curve, t));
    const own = places.map(({ t }) => widths.sides(from + (to - from) * t));
    places.forEach(({ steep, t }, step) => {
      const [point, along, sides] = [points[step]!, alongCurve(curve, t), own[step]!];
      if (step === 0 && before && bends(before.along, along)) {
        bend(point, before, along, sides);
      }

      const [a, b] = [Math.max(0, step - 1), Math.min(places.length - 1, step + 1)];
      const run = Math.hypot(points[b]!.x - points[a]!.x, points[b]!.y - points[a]!.y) || 1;
      const rise = (side: 'left' | 'right') => Math.max(-0.98, Math.min(0.98, ((own[b]![side] - own[a]![side]) * half) / run));
      // Facing along the line with y down, its left is this way.
      const [x, y] = [along.y, -along.x];
      // Where the line gets wider the pen touches its edge behind its middle, and ahead of that where it gets thinner.
      const edge = (side: 'left' | 'right', way: 1 | -1) => {
        const [off, slope] = [sides[side] * half, finish.cap ? 0 : rise(side)];
        const [back, out] = [-slope * off, Math.sqrt(1 - slope * slope) * off * way];
        return { x: point.x + along.x * back + x * out, y: point.y + along.y * back + y * out };
      };
      left.push(edge('left', 1));
      right.push(edge('right', -1));
      const turn = step ? Math.abs(Math.atan2(before!.along.x * along.y - before!.along.y * along.x, before!.along.x * along.x + before!.along.y * along.y)) : 0;
      if (steep && !finish.cap) {
        round(point, along, sides);
      } else if (turn > 1e-6 && run / (b - a) / turn < Math.max(sides.left, sides.right) * half * 1.1) {
        // Tighter than the line is wide: its inner side runs backwards over what the outer one goes around. The circle
        // stays within a straight cut near it.
        const room = Math.min(...cuts.map(({ x, y }) => Math.hypot(point.x - x, point.y - y)));
        round(point, along, sides, Math.max(inset, ((sides.left + sides.right) / 2) * half - room));
      }

      before = { along, sides };
    });
  });
  if (!left.length || !before) {
    return [];
  }

  const [first, last] = [parts[0]!, parts.at(-1)!];
  if (closed) {
    const along = alongCurve(first.curve, 0);
    if (bends(before.along, along)) {
      bend(first.curve[0], before, along, widths.sides(first.from));
    }

    return [left, right.reverse(), ...circles];
  }

  /** The end of the line, seen along `along` out of it, from its edge `from` to `to`; `pen` is the middle of the pen there. */
  const cap = (pen: Point, along: Point, from: Point, to: Point): Point[] => {
    const wide = Math.hypot(to.x - from.x, to.y - from.y) / 2;
    if (finish.cap || wide < precision) {
      const ahead = finish.cap === 'square' ? wide : 0;
      return ahead ? [{ x: from.x + along.x * ahead, y: from.y + along.y * ahead }, { x: to.x + along.x * ahead, y: to.y + along.y * ahead }] : [];
    }

    // Of the circles through both edges that whose middle is nearest to that of the pen: where the width changes on the way
    // they are not across from each other, and the pen reaches only about as far as them.
    const across = { x: (to.x - from.x) / (2 * wide), y: (to.y - from.y) / (2 * wide) };
    const off = (pen.x - (from.x + to.x) / 2) * across.x + (pen.y - (from.y + to.y) / 2) * across.y;
    const middle = { x: pen.x - across.x * off, y: pen.y - across.y * off };
    const [start, end] = [from, to].map(({ x, y }) => Math.atan2(y - middle.y, x - middle.x)) as [number, number];
    // Out of the line the round goes the way its sides do.
    const turn = ((end - start) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    return arc(middle, Math.hypot(from.x - middle.x, from.y - middle.y), start, turn, precision);
  };
  const start = alongCurve(first.curve, 0);
  /** Between its two sides, which need not be as far from the line. */
  const penAt = (point: Point, along: Point, { left, right }: Sides): Point => {
    const aside = ((left - right) * half) / 2;
    return { x: point.x + along.y * aside, y: point.y - along.x * aside };
  };
  return [[
    ...left, ...cap(penAt(last.curve[3], before.along, before.sides), before.along, left.at(-1)!, right.at(-1)!),
    ...right.toReversed(), ...cap(penAt(first.curve[0], start, widths.sides(first.from)), { x: -start.x, y: -start.y }, right[0]!, left[0]!)
  ], ...circles];
}

/** Whether a line going along `a` and then along `b` has a bend. */
function bends(a: Point, b: Point) {
  return Math.abs(a.x * b.y - a.y * b.x) > 1e-3 || a.x * b.x + a.y * b.y < 0;
}

/** Points on a circle from the angle `start` on over `turn`, both without its ends. */
function arc(center: Point, radius: number, start: number, turn: number, precision: number): Point[] {
  const steps = Math.ceil(Math.abs(turn) / stepAngle(radius, precision));
  return Array.from({ length: Math.max(0, steps - 1) }, (_, index) => {
    const angle = start + (turn * (index + 1)) / steps;
    return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
  });
}

/** The angle over which a straight side strays `precision` from a circle. */
function stepAngle(radius: number, precision: number) {
  return radius > precision ? Math.min(Math.PI / 4, 2 * Math.acos(1 - precision / radius)) : Math.PI / 2;
}

/** How many times the width of the line a pointed join may be long. */
const miterReach = 4;

/** `stops` in order at the places `place` gives them, those without one left out and one of any two at the same kept. */
export function movedStops(stops: readonly WidthStop[], place: (stop: WidthStop) => number | undefined): WidthStop[] {
  return stops.flatMap((stop) => {
    const at = place(stop);
    return at === undefined ? [] : [{ ...stop, at }];
  }).sort((a, b) => a.at - b.at).filter((stop, index, all) => !index || stop.at - all[index - 1]!.at > 1e-9);
}

/** `stops` of a line of `count` curves for the same line the other way round, where left is right. */
export function turnedStops(stops: readonly WidthStop[], count: number): WidthStop[] {
  return movedStops(stops, ({ at }) => count - at).map(({ at, left, right }) => ({ at, left: right, right: left }));
}

/** The stops of two lines of `counts` curves as one after the other; a line without any is as wide as its stroke. */
export function joinedStops(
  [first, second]: readonly [readonly WidthStop[] | undefined, readonly WidthStop[] | undefined], counts: readonly [number, number]
): WidthStop[] | undefined {
  if (!first && !second) {
    return undefined;
  }

  const even = (count: number) => [{ at: 0, left: 1, right: 1 }, { at: count, left: 1, right: 1 }];
  const [a, b] = [first ?? even(counts[0]), second ?? even(counts[1])];
  return movedStops([...a, ...b.map((stop) => ({ ...stop, at: stop.at + counts[0] }))], ({ at }) => at);
}

/** Places along a curve for the points of its sides, closer where its width changes much, and whether it does that steeply there. */
function placesOn(
  curve: Curve, half: number, plain: boolean | undefined, sides: (t: number) => Sides, precision: number
): { t: number; steep: boolean }[] {
  if (plain) {
    return [{ t: 0, steep: false }, { t: 1, steep: false }];
  }

  const widthAt = (t: number) => {
    const { left, right } = sides(t);
    return ((left + right) / 2) * half;
  };
  const places = [{ t: 0, steep: false }];
  let [point, width] = [curve[0], widthAt(0)];
  let from = 0;
  for (const to of stepsOf(curve, half, precision)) {
    const [next, nextWidth] = [curvePoint(curve, to), widthAt(to)];
    const change = Math.abs(nextWidth - width);
    const steep = change > steepness * Math.hypot(next.x - point.x, next.y - point.y);
    const parts = Math.min(24, Math.max(1, Math.ceil(change / (15 * precision))));
    places.at(-1)!.steep ||= steep;
    for (let part = 1; part <= parts; part++) {
      places.push({ t: from + ((to - from) * part) / parts, steep });
    }

    [from, point, width] = [to, next, nextWidth];
  }

  return places;
}

/** The change of half the width along the length over which circles stand out beyond the sides. */
const steepness = 0.4;

/** Where to cut a curve that is `half` wide on its sides, up to its end, for straight pieces that stay within `precision` of those. */
function stepsOf(curve: Curve, half: number, precision: number): number[] {
  const steps: number[] = [];
  // Half of a curve that bends one way and back looks straight at its ends, a quarter does not.
  const first = 4;
  const split = (from: number, to: number, start: Point, end: Point, before: Point, after: Point, depth: number) => {
    const turn = Math.abs(Math.atan2(before.x * after.y - before.y * after.x, before.x * after.x + before.y * after.y));
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    // An arc strays an eighth of its length times its turn from its chord; the outer side is the longer one.
    if (depth < 8 && (((length + turn * half) * turn) / 8 > precision || length > 120 * precision)) {
      const middle = (from + to) / 2;
      const [point, along] = [curvePoint(curve, middle), alongCurve(curve, middle)];
      split(from, middle, start, point, before, along, depth + 1);
      split(middle, to, point, end, along, after, depth + 1);
    } else {
      steps.push(to);
    }
  };
  let [point, along] = [curve[0], alongCurve(curve, 0)];
  for (let part = 1; part <= first; part++) {
    const to = part / first;
    const [next, nextAlong] = [curvePoint(curve, to), alongCurve(curve, to)];
    split((part - 1) / first, to, point, next, along, nextAlong, 0);
    [point, along] = [next, nextAlong];
  }

  return steps;
}

/** How long `curve` is between two places that are not far apart, by its speed at three of them (Gauss and Legendre). */
function curveLength([p0, p1, p2, p3]: Curve, from: number, to: number): number {
  const speed = (t: number) => {
    const s = 1 - t;
    const [a, b, c] = [s * s, 2 * s * t, t * t];
    return 3 * Math.hypot(a * (p1.x - p0.x) + b * (p2.x - p1.x) + c * (p3.x - p2.x), a * (p1.y - p0.y) + b * (p2.y - p1.y) + c * (p3.y - p2.y));
  };
  const [middle, half] = [(from + to) / 2, (to - from) / 2];
  const aside = half * Math.sqrt(0.6);
  return (half * (5 * speed(middle - aside) + 8 * speed(middle) + 5 * speed(middle + aside))) / 9;
}

/** The unit vector along `curve` at `t`, also at an end whose handle lies on it. */
export function alongCurve([p0, p1, p2, p3]: Curve, t: number): Point {
  const s = 1 - t;
  const slope = (axis: 'x' | 'y') => s * s * (p1[axis] - p0[axis]) + 2 * s * t * (p2[axis] - p1[axis]) + t * t * (p3[axis] - p2[axis]);
  for (const [x, y] of [
    [slope('x'), slope('y')], t < 0.5 ? [p2.x - p0.x, p2.y - p0.y] : [p3.x - p1.x, p3.y - p1.y], [p3.x - p0.x, p3.y - p0.y]
  ] as const) {
    const length = Math.hypot(x, y);
    if (length > 1e-9) {
      return { x: x / length, y: y / length };
    }
  }

  return { x: 1, y: 0 };
}

/** The polygon of a circle, turning the way the sides of a line do. */
function circle(center: Point, radius: number, precision: number): Point[] {
  return [{ x: center.x + radius, y: center.y }, ...arc(center, radius, 0, 2 * Math.PI, precision)];
}

/** The value of `side` along a line, through `stops`: Fritsch and Carlson's monotone cubic interpolation. */
function evenly(stops: readonly (Sides & { length: number })[], side: 'left' | 'right'): (length: number) => number {
  if (stops.length < 2) {
    return () => stops[0]?.[side] ?? 1;
  }

  const rises = stops.slice(1).map((stop, index) => {
    const run = stop.length - stops[index]!.length;
    return run > 1e-9 ? (stop[side] - stops[index]![side]) / run : 0;
  });
  const slopes = stops.map((_, index) => {
    const [before, after] = [rises[index - 1], rises[index]];
    return before === undefined || after === undefined || before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  return (length) => {
    if (length <= stops[0]!.length || length >= stops.at(-1)!.length) {
      return stops.at(length <= stops[0]!.length ? 0 : -1)![side];
    }

    const [a, b, index] = between(stops, (stop) => stop.length, length);
    const next = index + 1;
    const run = b.length - a.length;
    const t = share(a.length, b.length, length);
    const s = 1 - t;
    return a[side] * (1 + 2 * t) * s * s + b[side] * t * t * (3 - 2 * t) + run * (slopes[next - 1]! * t * s * s - slopes[next]! * t * t * s);
  };
}

/** The two of `marks`, which are in order of `of`, that `value` lies between, and the index of the first. */
function between<Mark>(marks: readonly Mark[], of: (mark: Mark) => number, value: number): [Mark, Mark, number] {
  let [low, high] = [0, Math.max(1, marks.length - 1)];
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (of(marks[middle]!) <= value) {
      low = middle;
    } else {
      high = middle;
    }
  }

  return [marks[low]!, marks[high] ?? marks[low]!, low];
}

/** How far `value` is from `a` to `b`, from 0 to 1. */
function share(a: number, b: number, value: number) {
  return b > a ? Math.min(1, Math.max(0, (value - a) / (b - a))) : 0;
}

const rulerSteps = 24;
