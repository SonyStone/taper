import type { Point } from '@taperpaint/core/camera';
import { curveOf, distanceBetween, withHandle, type PathLine } from './pathEdit';

/**
 * How full a curve is whose handles pull it to the same side: how far they reach, whatever way they point. After the
 * lines that Eduardo Tunni draws between the handles of letters.
 */
export type Fullness = {
  /** The middle between the ends of the two handles. */
  middle: Point;
  /** The unit vector from the straight way between the ends of the curve to the side it bends to. */
  outward: Point;
  /** How far on that side `middle` is. */
  height: number;
  /**
   * How much of the way to where both handles would meet each of them takes, 1 there and 0.55 in a quarter of a circle.
   * Undefined where they never meet, as in half a circle.
   */
  shares?: readonly [out: number, into: number];
  /** Both handles take the same share, or are as long where they never meet. */
  even: boolean;
};

/** Undefined for a curve that lacks a handle, is flat, or bends to both sides, and for one that ends where it starts. */
export function fullnessOf(line: PathLine, curve: number): Fullness | undefined {
  const [from, out, into, to] = curveOf(line, curve);
  const chord = distanceBetween(from, to);
  if (chord < 1e-9) {
    return undefined;
  }

  const [first, second] = [away(from, out), away(to, into)];
  const across = { x: (from.y - to.y) / chord, y: (to.x - from.x) / chord };
  const heights = [first.x * across.x + first.y * across.y, second.x * across.x + second.y * across.y] as const;
  if (heights[0] * heights[1] <= 0 || Math.min(...heights.map(Math.abs)) < chord * flat) {
    return undefined;
  }

  const side = Math.sign(heights[0]);
  const shares = sharesOf(away(from, to), first, second);
  const [reach, other] = shares ?? [Math.hypot(first.x, first.y), Math.hypot(second.x, second.y)];
  return {
    middle: { x: (out.x + into.x) / 2, y: (out.y + into.y) / 2 }, outward: { x: across.x * side, y: across.y * side },
    height: Math.abs(heights[0] + heights[1]) / 2, ...(shares && { shares }),
    even: Math.abs(reach - other) <= 1e-3 * Math.max(reach, other)
  };
}

/**
 * Makes both handles of a curve that has a {@link Fullness} longer or shorter by `factor`. They keep pointing where
 * they do, so that nothing else of the line changes. They stop where they would meet, or where they are if that is beyond, and before they are gone.
 */
export function fillCurve(line: PathLine, curve: number, factor: number): PathLine {
  const { shares } = fullnessOf(line, curve)!;
  const most = shares ? Math.max(1, 1 / Math.max(...shares)) : Infinity;
  const own = Math.min(most, Math.max(leastFactor, factor));
  return withReach(line, curve, [own, own]);
}

/** Makes a curve {@link Fullness.even}, on average as full as it was. */
export function evenCurveOut(line: PathLine, curve: number): PathLine {
  const [from, out, into, to] = curveOf(line, curve);
  const { shares, even } = fullnessOf(line, curve)!;
  const [first, second] = shares ?? [distanceBetween(from, out), distanceBetween(to, into)];
  const middle = (first + second) / 2;
  return even ? line : withReach(line, curve, [middle / first, middle / second]);
}

/** For people to read: how much of the way to where they meet the handles take on average, if they do. */
export function percentOf({ shares }: Fullness): string | undefined {
  return shares && `${Math.round((shares[0] + shares[1]) * 50)} %`;
}

function withReach(line: PathLine, curve: number, [first, second]: readonly [number, number]): PathLine {
  const [from, out, into, to] = curveOf(line, curve);
  const end = (curve + 1) % line.nodes.length;
  const nodes = line.nodes
    .with(curve, withHandle(line.nodes[curve]!, 'out', { x: from.x + (out.x - from.x) * first, y: from.y + (out.y - from.y) * first }))
    .with(end, withHandle(line.nodes[end]!, 'in', { x: to.x + (into.x - to.x) * second, y: to.y + (into.y - to.y) * second }));
  return { ...line, nodes };
}

/** What `first` from the start and `second` from the end, `way` from there, are of the way to where they cross. */
function sharesOf(way: Point, first: Point, second: Point): Fullness['shares'] {
  const turn = cross(first, second);
  if (Math.abs(turn) <= Math.hypot(first.x, first.y) * Math.hypot(second.x, second.y) * parallel) {
    return undefined;
  }

  const [out, into] = [turn / cross(way, second), turn / cross(way, first)];
  return out > 0 && into > 0 ? [out, into] : undefined;
}

function away(from: Point, to: Point): Point {
  return { x: to.x - from.x, y: to.y - from.y };
}

function cross(a: Point, b: Point) {
  return a.x * b.y - a.y * b.x;
}

/** How far a handle reaches to the side of a straight line, as a share of its length, for rounding not to decide on which side it is. */
const flat = 1e-6;
/** The sine of the angle between two handles that count as parallel. */
const parallel = 1e-6;
/** One drag leaves a handle at least this much of its length: without any it would not point anywhere. */
const leastFactor = 0.05;
