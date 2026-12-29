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
    let before = curve[0];
    const steps = straight ? 1 : rulerSteps;
    for (let step = 1; step <= steps; step++) {
      const point = curvePoint(curve, step / steps);
      ruler.push({ at: from + ((to - from) * step) / steps, length: ruler.at(-1)!.length + Math.hypot(point.x - before.x, point.y - before.y) });
      before = point;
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

/**
 * The area of a line of varying width, what a round pen of that width covers, as contours to fill by the nonzero rule:
 * its two sides, and circles where it turns, ends, or gets thin so fast that a place before covers it. `half` is half the width of its stroke; `flat` ends it without a round. Straight pieces stand for curves, no
 * farther off than a tenth of a pixel.
 */
export function lineBand(parts: readonly LinePart[], widths: LineWidths, half: number, closed: boolean, flat = false): Point[][] {
  const [left, right, circles]: [Point[], Point[], Point[][]] = [[], [], []];
  let before: Point | undefined;
  const put = (point: Point, along: Point, sides: Sides, round: boolean, rises: Sides = { left: 0, right: 0 }) => {
    const [l, r] = [sides.left * half, sides.right * half];
    // Facing along the line with y down, its left is this way.
    const [x, y] = [along.y, -along.x];
    // Where the line gets wider the pen touches its edge behind its middle, and ahead of that where it gets thinner.
    const edge = (off: number, rise: number, way: 1 | -1) => {
      const [back, out] = [-rise * off, Math.sqrt(1 - rise * rise) * off * way];
      return { x: point.x + along.x * back + x * out, y: point.y + along.y * back + y * out };
    };
    left.push(edge(l, rises.left, 1));
    right.push(edge(r, rises.right, -1));
    if (round && l + r > 0) {
      circles.push(circle({ x: point.x + (x * (l - r)) / 2, y: point.y + (y * (l - r)) / 2 }, (l + r) / 2));
    }
  };
  parts.forEach(({ curve, from, to }, index) => {
    const places = placesOn(curve, half, (t) => widths.sides(from + (to - from) * t));
    const points = places.map(({ t }) => curvePoint(curve, t));
    const own = places.map(({ t }) => widths.sides(from + (to - from) * t));
    places.forEach(({ steep, t }, step) => {
      const point = points[step]!;
      const [a, b] = [Math.max(0, step - 1), Math.min(places.length - 1, step + 1)];
      const run = Math.hypot(points[b]!.x - points[a]!.x, points[b]!.y - points[a]!.y) || 1;
      const rise = (side: 'left' | 'right') => (flat ? 0 : Math.max(-0.98, Math.min(0.98, ((own[b]![side] - own[a]![side]) * half) / run)));
      const along = alongCurve(curve, t);
      const ends = !closed && !flat && ((index === 0 && step === 0) || (index === parts.length - 1 && step === places.length - 1));
      const turn = before ? Math.abs(before.x * along.y - before.y * along.x) + (before.x * along.x + before.y * along.y < 0 ? 2 : 0) : 0;
      if (step === 0 && index > 0 && turn > 1e-3) {
        // The inner side of a bend goes through its point, so that what it folds over is not taken away.
        left.push(point);
        right.push(point);
      }

      put(point, along, own[step]!, ends || turn > 0.12 || (steep && !flat), { left: rise('left'), right: rise('right') });
      before = along;
    });
  });
  if (!left.length) {
    return [];
  }

  if (closed) {
    const [first, last] = [alongCurve(parts[0]!.curve, 0), before!];
    if (first.x * last.x + first.y * last.y < 0.995) {
      put(parts[0]!.curve[0], first, widths.sides(parts[0]!.from), true);
    }

    return [left, right.reverse(), ...circles];
  }

  return [[...left, ...right.reverse()], ...circles];
}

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
function placesOn(curve: Curve, half: number, sides: (t: number) => Sides): { t: number; steep: boolean }[] {
  const steps = stepsOf(curve, half);
  const widthAt = (t: number) => {
    const { left, right } = sides(t);
    return ((left + right) / 2) * half;
  };
  const places = [{ t: 0, steep: false }];
  let [point, width] = [curve[0], widthAt(0)];
  for (let step = 1; step <= steps; step++) {
    const [from, to] = [(step - 1) / steps, step / steps];
    const [next, nextWidth] = [curvePoint(curve, to), widthAt(to)];
    const change = Math.abs(nextWidth - width);
    const steep = change > steepness * Math.hypot(next.x - point.x, next.y - point.y);
    const parts = Math.min(24, Math.max(1, Math.ceil(change / 1.5)));
    places.at(-1)!.steep ||= steep;
    for (let part = 1; part <= parts; part++) {
      places.push({ t: from + ((to - from) * part) / parts, steep });
    }

    [point, width] = [next, nextWidth];
  }

  return places;
}

/** The change of half the width along the length over which circles stand out beyond the sides. */
const steepness = 0.4;

/** The steps of a curve that is `half` wide on its sides: by how far it bends off its chord, how much it turns, and how long it is. */
function stepsOf(curve: Curve, half: number): number {
  const [from, out, into, to] = curve;
  const legs = [[from, out], [out, into], [into, to]].map(([a, b]) => ({ x: b!.x - a!.x, y: b!.y - a!.y })).filter(({ x, y }) => x || y);
  const length = legs.reduce((sum, { x, y }) => sum + Math.hypot(x, y), 0);
  const turn = legs.slice(1).reduce((sum, leg, index) => sum + Math.abs(Math.atan2(legs[index]!.x * leg.y - legs[index]!.y * leg.x, legs[index]!.x * leg.x + legs[index]!.y * leg.y)), 0);
  // A step of an arc of radius r that turns by a strays r a² / 8 from it.
  const outer = turn ? length / turn + half : 0;
  return Math.min(256, Math.max(1, Math.ceil(turn / Math.sqrt(0.8 / Math.max(outer, 1))), Math.ceil(length / 12)));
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
function circle(center: Point, radius: number): Point[] {
  const count = Math.max(8, Math.ceil(Math.PI / Math.acos(Math.max(0, 1 - 0.1 / Math.max(radius, 0.2)))));
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * 2 * Math.PI;
    return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
  });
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
