import { curvePoint, type Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { lineParts } from '@taperpaint/core/vectorCorners';
import { curveOf, distanceBetween, neighbour, opposite, withHandle, type PathLine, type Side } from './pathEdit';

/** How much a line bends all along it, as pairs of points: each two are the ends of a straight piece. */
export type Comb = {
  /** From places of the line to the side it bends away from. */
  teeth: readonly Point[];
  /** Along the ends of the teeth. */
  crest: readonly Point[];
  /** From tooth to tooth where the line goes through a point without a corner and yet bends more or less at once. */
  jumps: readonly Point[];
};

/**
 * The comb of a line as its corners are made. A tooth is as long as the line bends there on the screen: a circle of
 * {@link halfRadius} gives half of {@link longest}, a straight line none, and nothing more than all of it. `scale` is
 * the CSS pixels a document pixel takes.
 */
export function combOf(line: PathLine, scale: number): Comb {
  const parts = lineParts(line);
  const teeth = parts.map(({ curve, straight }) => {
    const [start, out, into, end] = curve;
    const length = distanceBetween(start, out) + distanceBetween(out, into) + distanceBetween(into, end);
    const count = straight ? 1 : Math.min(mostTeeth, Math.max(leastTeeth, Math.ceil((length * scale) / between)));
    return Array.from({ length: count + 1 }, (_, index) => tooth(curve, index / count, straight ? undefined : scale));
  });
  const joints = teeth.map((own, index) => [own.at(-1)!, (teeth[index + 1] ?? (line.closed ? teeth[0] : undefined))?.[0]] as const);
  return {
    teeth: teeth.flatMap((own, index) => (parts[index]!.straight ? [] : own.flatMap(({ from, to }) => [from, to]))),
    crest: teeth.flatMap((own, index) => (parts[index]!.straight ? [] : own.slice(1).flatMap(({ to }, place) => [own[place]!.to, to]))),
    jumps: joints.flatMap(([before, after]) => (
      after && before.along.x * after.along.x + before.along.y * after.along.y > unbent && distanceBetween(before.to, after.to) * scale > 1 ? [before.to, after.to] : []
    ))
  };
}

/**
 * The handle on `side` of a point that the line goes through unbent, made as long as it has to be for the line to bend
 * as much after the point as before it. Undefined where no length does that: next to a straight line, and between bends
 * to opposite sides.
 */
export function evenedHandle(line: PathLine, index: number, side: Side): Point | undefined {
  const node = line.nodes[index]!;
  const [own, other] = [bendOf(line, index, side), bendOf(line, index, opposite(side))];
  const share = own && other && -own.off / other.off;
  if (!share || !(share > 0 && share < Infinity)) {
    return undefined;
  }

  // A curve bends at its end by two thirds of how far aside its other handle is, over the square of its own handle.
  const reach = other.reach * Math.sqrt(share);
  return { x: node.x + own.along.x * reach, y: node.y + own.along.y * reach };
}

/** `line` with the handle on `side` of a point at `to`, on the way it points already. */
export function withReach(line: PathLine, index: number, side: Side, to: Point): PathLine {
  return { ...line, nodes: line.nodes.with(index, withHandle(line.nodes[index]!, side, to)) };
}

/** The way a handle points, how long it is, and how far to one side of that way the curve is pulled from its other end. */
function bendOf(line: PathLine, index: number, side: Side): { along: Point; reach: number; off: number } | undefined {
  const node = line.nodes[index]!;
  const handle = node[side];
  const next = neighbour(line, index, side);
  if (!handle || next === undefined) {
    return undefined;
  }

  const [, out, into] = curveOf(line, side === 'out' ? index : next);
  const far = side === 'out' ? into : out;
  const reach = distanceBetween(node, handle);
  const along = { x: (handle.x - node.x) / reach, y: (handle.y - node.y) / reach };
  return { along, reach, off: along.x * (far.y - node.y) - along.y * (far.x - node.x) };
}

/** The tooth at `t`, none long without a `scale`. */
function tooth(curve: Curve, t: number, scale: number | undefined): { from: Point; to: Point; along: Point } {
  const from = curvePoint(curve, t);
  // Where a curve starts without a handle it has no direction yet.
  const { along, bend } = bendAt(curve, Math.min(1 - besideEnd, Math.max(besideEnd, t)));
  const turn = scale ? (Math.abs(bend) / scale) * halfRadius : 0;
  const length = scale ? (Math.sign(bend) * longest * (turn === Infinity ? 1 : turn / (1 + turn))) / scale : 0;
  return { from, along, to: { x: from.x + along.y * length, y: from.y - along.x * length } };
}

/** The unit vector along `curve` at `t`, and one over the radius of the circle that it bends like, positive for a turn from x to y. */
function bendAt([p0, p1, p2, p3]: Curve, t: number): { along: Point; bend: number } {
  const s = 1 - t;
  const first = (a: number, b: number, c: number, d: number) => 3 * (s * s * (b - a) + 2 * s * t * (c - b) + t * t * (d - c));
  const second = (a: number, b: number, c: number, d: number) => 6 * (s * (c - 2 * b + a) + t * (d - 2 * c + b));
  const [dx, dy] = [first(p0.x, p1.x, p2.x, p3.x), first(p0.y, p1.y, p2.y, p3.y)];
  const speed = Math.hypot(dx, dy);
  if (!speed) {
    return { along: { x: 0, y: 0 }, bend: 0 };
  }

  return {
    along: { x: dx / speed, y: dy / speed },
    bend: (dx * second(p0.y, p1.y, p2.y, p3.y) - dy * second(p0.x, p1.x, p2.x, p3.x)) / speed ** 3
  };
}

/** The longest tooth, in CSS pixels. */
const longest = 72;
/** The radius of a circle with teeth half as long, in CSS pixels. */
const halfRadius = 100;
/** CSS pixels from tooth to tooth, about, and how few and how many a curve has whatever its length. */
const between = 7;
const leastTeeth = 8;
const mostTeeth = 48;
/** How far beside the ends of a curve it is asked for its direction and bend there, as a share of it. */
const besideEnd = 1e-4;
/** The cosine between the ways before and after a point under which the line has a corner there, about a degree. */
const unbent = 0.9998;
