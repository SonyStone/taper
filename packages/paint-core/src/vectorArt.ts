import { z } from 'zod';
import { curvePoint, splitCurve, type Curve } from './bezier';
import type { Point } from './camera';
import { colorSchema } from './vectorPaint';
import type { Curves } from './vectorShapes';
import { alongCurve, type LinePart, type LineWidths } from './vectorWidths';

const finite = z.number().finite();

/**
 * A drawing that a line is made of in place of an even stroke. It lies in a space of its own along a straight line from
 * (0, 0) to (`length`, 0), one unit from its upper side to its lower one, which is the width of the line.
 */
export const artSchema = z.object({
  /** What it was called where it was chosen from a list. */
  name: z.string().max(200).optional(),
  /** Its areas, bottom to top, each by the nonzero rule: closed contours, one as where it starts and then cubic curves of six numbers. */
  parts: z.array(z.object({
    color: colorSchema,
    contours: z.array(z.array(finite).min(8).max(60_000).refine(({ length }) => length % 6 === 2, { message: 'A contour has half a curve.' })).min(1).max(5_000)
  })).min(1).max(500),
  length: finite.positive().max(10_000),
  /** It comes one after another along the line, as long as it is, instead of once from end to end. `gap` is between two, in widths of the line. */
  repeats: z.object({ gap: finite.min(-100).max(1_000) }).optional(),
  /** All of it has the color of the line. */
  tinted: z.literal(true).optional()
});
export type LineArt = z.infer<typeof artSchema>;

/**
 * The areas of `art` bent along a line that is `width` wide, bottom to top, no farther than `tolerance` from where it
 * belongs. Its upper side lies on the left of the line. It gets as thick as the line is at each place. One that repeats is made a little longer
 * or shorter, so that it goes from end to end of the line, or around a closed one, a whole number of times.
 */
export function artAlong(parts: readonly LinePart[], along: LineWidths, closed: boolean, art: LineArt, width: number, tolerance: number): { color: string; curves: Curves[] }[] {
  const { whole } = along;
  if (!parts.length || !(whole > 0)) {
    return [];
  }

  const single = art.length * width;
  // One that overlaps itself so much that it would stay in place goes on a little.
  const period = Math.max(single + (art.repeats?.gap ?? 0) * width, single / 100);
  /** How long so many of them are; the last one of an open line has no gap after it. */
  const lengthOf = (count: number) => (closed && art.repeats ? count * period : (count - 1) * period + single);
  const count = art.repeats ? Math.max(1, Math.min(mostCopies, Math.round((whole - lengthOf(0)) / period))) : 1;
  const pace = whole / lengthOf(count);
  const place = placeOn(parts, along);
  return art.parts.map(({ color, contours }) => ({ color, curves: contours.flatMap((contour) => Array.from({ length: count }, (_, copy): Curves => {
    const bend = (point: Point): Point => {
      const { on, ahead, left, right } = place(copy * period * pace + point.x * width * pace);
      const across = point.y * width * (point.y < 0 ? left : right);
      return { x: on.x - ahead.y * across, y: on.y + ahead.x * across };
    };
    const at = (index: number): Point => ({ x: contour[index]!, y: contour[index + 1]! });
    const curves: Curves['curves'] = [];
    let from = at(0);
    for (let index = 2; index < contour.length; index += 6) {
      const curve: Curve = [from, at(index), at(index + 2), at(index + 4)];
      bent(curve, bend, tolerance, curves);
      from = curve[3];
    }

    return { start: bend(at(0)), curves, closed: true };
  })) }));
}

/** `art` with its upper side as its lower one. */
export function mirroredArt(art: LineArt): LineArt {
  return { ...art, parts: art.parts.map((part) => ({ ...part, contours: part.contours.map((contour) => contour.map((value, index) => (index % 2 ? -value : value))) })) };
}

/** Adds the curves that `curve` becomes under `bend` to `into`, as few as stay within `tolerance`. */
function bent(curve: Curve, bend: (point: Point) => Point, tolerance: number, into: Curves['curves'], depth = 0) {
  const [from, to] = [bend(curve[0]), bend(curve[3])];
  const near = 1e-3;
  /** How fast the bent curve leaves one of its ends, from a point near to it. */
  const speed = (t: number, end: Point): Point => {
    const { x, y } = bend(curvePoint(curve, t ? 1 - near : near));
    return t ? { x: (end.x - x) / near, y: (end.y - y) / near } : { x: (x - end.x) / near, y: (y - end.y) / near };
  };
  const [leaves, arrives] = [speed(0, from), speed(1, to)];
  const whole: Curve = [from, { x: from.x + leaves.x / 3, y: from.y + leaves.y / 3 }, { x: to.x - arrives.x / 3, y: to.y - arrives.y / 3 }, to];
  const strays = [0.25, 0.5, 0.75].some((t) => {
    const [a, b] = [curvePoint(whole, t), bend(curvePoint(curve, t))];
    return Math.hypot(a.x - b.x, a.y - b.y) > tolerance;
  });
  if (strays && depth < mostHalvings) {
    const [first, second] = splitCurve(curve, 0.5);
    bent(first, bend, tolerance, into, depth + 1);
    bent(second, bend, tolerance, into, depth + 1);
  } else {
    into.push(strays ? [from, to, to] : [whole[1], whole[2], to]);
  }
}

/** Finds the point `length` along a line, the way it goes there and how wide it is on both sides, as shares of half its width. */
function placeOn(parts: readonly LinePart[], along: LineWidths) {
  let latest: { length: number; found: { on: Point; ahead: Point; left: number; right: number } } | undefined;
  return (length: number) => {
    if (latest?.length !== length) {
      const kept = Math.min(along.whole, Math.max(0, length));
      const at = along.placeAt(kept);
      let [low, high] = [0, parts.length - 1];
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (parts[middle]!.from <= at) {
          low = middle;
        } else {
          high = middle - 1;
        }
      }

      const { curve, from, to } = parts[low]!;
      const t = Math.min(1, Math.max(0, (at - from) / (to - from)));
      latest = { length, found: { on: curvePoint(curve, t), ahead: alongCurve(curve, t), ...along.sidesAt(kept) } };
    }

    return latest.found;
  };
}

/** How often one line repeats its drawing at most; a longer one stretches them. */
const mostCopies = 2_000;
/** How often a curve is halved at most, as where the line has a corner, over which nothing goes without a break. */
const mostHalvings = 7;
