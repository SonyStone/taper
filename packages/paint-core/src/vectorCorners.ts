import { curvePoint, evenedCurve, isStraightCurve, nearestOnCurve, splitCurve, type Curve } from './bezier';
import type { Point } from './camera';
import type { Curves, VectorNode } from './vectorShapes';
import { linePart, type LinePart } from './vectorWidths';

/** What a corner is made into: a round of its radius, the same round turned into the shape, or a straight cut between the ends of it. */
export const cornerKinds = ['round', 'inverted', 'cut'] as const;
export type CornerKind = (typeof cornerKinds)[number];

/** A line of a path, as `VectorGeometry` has it. */
type Line = { readonly closed: boolean; readonly nodes: readonly VectorNode[] };

/** The outline of `line`, its corners made what they say. */
export function lineCurves(line: Line): Curves {
  const parts = lineParts(line);
  return parts.length ? partCurves(parts, line.closed) : { start: place(line.nodes[0]!), closed: line.closed, curves: [] };
}

/** `parts`, of which there are some, as one outline. */
export function partCurves(parts: readonly LinePart[], closed: boolean): Curves {
  return {
    start: parts[0]!.curve[0], closed,
    curves: parts.map(({ curve: [start, out, into, end], straight }) => (straight ? [start, end, end] : [out, into, end]))
  };
}

/** The curves of that outline, each with the places of the line's own curves that it goes between; a corner goes over its point. */
export function lineParts(line: Line): LinePart[] {
  const { closed, nodes } = line;
  const curves = Array.from({ length: closed && nodes.length > 1 ? nodes.length : nodes.length - 1 }, (_, index) => curveFrom(nodes, index));
  const arcs = nodes.map((_, index) => cornerArc(line, index));
  if (!arcs.some((arc) => arc)) {
    return curves.map((curve, index) => linePart(curve, index, index + 1));
  }

  const parts: LinePart[] = [];
  curves.forEach((curve, index) => {
    const [begins, ends] = [arcs[index], arcs[(index + 1) % nodes.length]];
    // `ends` cuts the end of this curve off, and `begins` its start; neither reaches over the other.
    const [from, to] = [begins?.after ?? 0, ends ? ends.before : 1];
    if (begins) {
      const round = roundOf(begins, nodes[index]!.corner!.kind);
      const [start, end] = [index - 1 + begins.before, index + begins.after];
      round.forEach((curve, step) => parts.push(linePart(curve, start + ((end - start) * step) / round.length, start + ((end - start) * (step + 1)) / round.length)));
    }

    if (to > from) {
      const even = evenedCurve(curve);
      const shorter = to < 1 ? splitCurve(even, to)[0] : even;
      parts.push({
        curve: from > 0 ? splitCurve(shorter, from / to)[1] : shorter, from: index + from, to: index + to, ...(isStraightCurve(curve) && { straight: true })
      });
    }
  });
  return parts;
}

/** The circle that rounds a corner: it touches the curve before the point at its `before` and the one after it at its `after`. */
export type CornerArc = { center: Point; radius: number; from: Point; to: Point; before: number; after: number };

/**
 * The circle that rounds the point at `index`, whose radius is the largest up to the one asked for that fits: at most
 * half of a curve goes to a corner that shares it with another. Undefined for a point without such a corner, at an end
 * of an open line and where the line does not bend.
 */
export function cornerArc(line: Line, index: number): CornerArc | undefined {
  const { closed, nodes } = line;
  const node = nodes[index]!;
  if (!node.corner?.radius || nodes.length < 2 || (!closed && (index === 0 || index === nodes.length - 1))) {
    return undefined;
  }

  const previous = (index - 1 + nodes.length) % nodes.length;
  const next = (index + 1) % nodes.length;
  const reach = (other: number) => (nodes[other]!.corner?.radius && (closed || (other > 0 && other < nodes.length - 1)) ? 0.5 : 1);
  const [a, b, c, d] = curveFrom(nodes, previous);
  // Both sides lead away from the corner.
  const sides: [Side, Side] = [{ curve: [d, c, b, a], most: reach(previous) }, { curve: curveFrom(nodes, index), most: reach(next) }];
  const [first, second] = sides.map(({ curve }) => leaving(curve, 0));
  const turn = first && second ? first.x * second.y - first.y * second.x : 0;
  if (Math.abs(turn) < 1e-6) {
    return undefined;
  }

  const found = isStraightCurve(sides[0].curve) && isStraightCurve(sides[1].curve)
    ? betweenLines(sides, first!, second!, node.corner.radius)
    : betweenCurves(sides.map(({ curve, most }) => ({ curve: evenedCurve(curve), most })) as [Side, Side], Math.sign(turn), node.corner.radius);
  return found && { ...found, before: 1 - found.before };
}

type Side = { curve: Curve; /** How far along the curve the corner may go. */ most: number };

/** The circle in the corner of two straight lines; `before` and `after` lead away from the corner. */
function betweenLines([one, other]: [Side, Side], first: Point, second: Point, radius: number): CornerArc {
  const corner = one.curve[0];
  const [long, wide] = [one, other].map(({ curve }) => distance(curve[0], curve[3])) as [number, number];
  // The tangent of half the angle between the lines.
  const slope = Math.sqrt((1 - dot(first, second)) / (1 + dot(first, second)));
  const reach = Math.min(radius / slope, one.most * long, other.most * wide);
  const size = reach * slope;
  const [from, to] = [first, second].map((side) => ({ x: corner.x + side.x * reach, y: corner.y + side.y * reach })) as [Point, Point];
  const half = unit({ x: first.x + second.x, y: first.y + second.y })!;
  const away = Math.hypot(reach, size);
  return { center: { x: corner.x + half.x * away, y: corner.y + half.y * away }, radius: size, from, to, before: reach / long, after: reach / wide };
}

/** The circle that touches two curves near their common start, on the side where they turn to each other. */
function betweenCurves(sides: [Side, Side], turn: number, radius: number): CornerArc | undefined {
  const whole = touching(sides, turn, radius);
  if (whole) {
    return whole;
  }

  let [fits, least, most]: [CornerArc | undefined, number, number] = [undefined, 0, radius];
  for (let round = 0; round < 24; round++) {
    const middle = (least + most) / 2;
    const found = touching(sides, turn, middle);
    if (found) {
      [fits, least] = [found, middle];
    } else {
      most = middle;
    }
  }

  return fits;
}

/** The first circle of `radius` that rolls along one side and touches the other. */
function touching([one, other]: [Side, Side], turn: number, radius: number): CornerArc | undefined {
  const reached = splitCurve(other.curve, other.most)[0];
  const at = (t: number) => {
    const from = curvePoint(one.curve, t);
    const along = leaving(one.curve, t)!;
    const center = { x: from.x - along.y * turn * radius, y: from.y + along.x * turn * radius };
    return { from, center, ...nearestOnCurve(reached, center) };
  };
  let before = 0;
  for (let step = 1; step <= rollSteps; step++) {
    const t = (step / rollSteps) * one.most;
    if (at(t).distance >= radius) {
      let [inside, outside] = [before, t];
      for (let round = 0; round < 40; round++) {
        const middle = (inside + outside) / 2;
        if (at(middle).distance >= radius) {
          outside = middle;
        } else {
          inside = middle;
        }
      }

      const { center, from, point, t: after } = at(outside);
      // At its very end the other side is not touched but passed.
      return after < 1 ? { center, radius, from, to: point, before: outside, after: after * other.most } : undefined;
    }

    before = t;
  }
}

/** The curves that a corner of `kind` has in place of its point. */
function roundOf({ center, radius, from, to }: CornerArc, kind: CornerKind): Curve[] {
  if (kind === 'cut') {
    return [[from, from, to, to]];
  }

  const start = Math.atan2(from.y - center.y, from.x - center.x);
  const sweep = Math.atan2(
    (from.x - center.x) * (to.y - center.y) - (from.y - center.y) * (to.x - center.x), dot(minus(from, center), minus(to, center))
  );
  const count = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const pull = (4 / 3) * Math.tan(sweep / count / 4) * radius;
  const curves = Array.from({ length: count }, (_, index): Curve => {
    const [a, b] = [start + (sweep * index) / count, start + (sweep * (index + 1)) / count];
    const [p, q] = [a, b].map((angle) => ({ x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius })) as [Point, Point];
    return [
      p, { x: p.x - Math.sin(a) * pull, y: p.y + Math.cos(a) * pull }, { x: q.x + Math.sin(b) * pull, y: q.y - Math.cos(b) * pull }, q
    ];
  });
  // The ends are met exactly, so that a straight line goes on from them.
  curves[0] = [from, ...curves[0]!.slice(1)] as unknown as Curve;
  curves[count - 1] = [...curves[count - 1]!.slice(0, 3), to] as unknown as Curve;
  if (kind === 'round') {
    return curves;
  }

  const chord = unit(minus(to, from))!;
  return curves.map((curve) => curve.map((point) => {
    const off = minus(point, from);
    const along = dot(off, chord);
    return { x: from.x + 2 * along * chord.x - off.x, y: from.y + 2 * along * chord.y - off.y };
  }) as unknown as Curve);
}

function curveFrom(nodes: readonly VectorNode[], index: number): Curve {
  const [from, to] = [nodes[index]!, nodes[(index + 1) % nodes.length]!];
  return [place(from), place(from.out ?? from), place(to.in ?? to), place(to)];
}

/** The unit vector along `curve` at `t`, also at an end whose handle lies on it. */
function leaving(curve: Curve, t: number): Point | undefined {
  const [p0, p1, p2, p3] = curve;
  const s = 1 - t;
  const slope = (axis: 'x' | 'y') => s * s * (p1[axis] - p0[axis]) + 2 * s * t * (p2[axis] - p1[axis]) + t * t * (p3[axis] - p2[axis]);
  const straight = unit({ x: slope('x'), y: slope('y') });
  return straight ?? (t < 0.5 ? unit(minus(p2, p0)) ?? unit(minus(p3, p0)) : unit(minus(p3, p1)) ?? unit(minus(p3, p0)));
}

function unit({ x, y }: Point): Point | undefined {
  const length = Math.hypot(x, y);
  return length > 1e-9 ? { x: x / length, y: y / length } : undefined;
}

function place({ x, y }: Point): Point {
  return { x, y };
}

function minus(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}

function dot(a: Point, b: Point) {
  return a.x * b.x + a.y * b.y;
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Places along a curve where a circle is held against the other one before the place between two is narrowed down. */
const rollSteps = 32;
