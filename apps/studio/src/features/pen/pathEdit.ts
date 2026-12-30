import { curvePoint, fitCurve, nearestOnCurve, splitCurve, type Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { cornerArc, type CornerArc, type CornerKind } from '@taperpaint/core/vectorCorners';
import { createLineWidths, joinedStops, movedStops, turnedStops, type WidthStop } from '@taperpaint/core/vectorWidths';
import { applyMatrix, invertMatrix, isMirrored, mirroredStops, outline, type Curves, type VectorNode, type VectorShape } from '@taperpaint/core/vectorShapes';

/**
 * One line of a path on the drawing. Lines never change: an edit makes new ones and shares the points it left alone.
 * `widths` stay where they are on the line while its points are changed.
 */
export type PathLine = { readonly closed: boolean; readonly nodes: readonly VectorNode[]; readonly widths?: readonly WidthStop[] };
/** The handle before or after a point. */
export type Side = 'in' | 'out';
/** What a point can be: without handles, with handles of their own, or with the line going through without a bend. */
export type NodeKind = 'sharp' | 'corner' | 'smooth';

/**
 * The lines of `shape` where they lie on the drawing, and the way back: `close` makes a shape of changed ones, a path
 * from then on. A rectangle has its four corners, rounded as it is, and an ellipse the points of its outline. Undefined for text, and for a shape that
 * its placement flattens onto a line.
 */
export function openPath(shape: VectorShape): { lines: readonly PathLine[]; close: (lines: readonly PathLine[]) => VectorShape } | undefined {
  const { geometry, matrix } = shape;
  const back = invertMatrix(matrix);
  if (geometry.kind === 'text' || !back) {
    return undefined;
  }

  const own = geometry.kind === 'path'
    ? geometry.subpaths
    : geometry.kind === 'ellipse'
      ? outline(geometry).map((curves) => outlineLine(curves, true))
      : outline({ ...geometry, radius: 0 }).map((curves) => outlineLine(curves, false)).map((line) => (
          geometry.radius ? line.nodes.reduce((rounded, _, index) => setCorner(rounded, index, { radius: geometry.radius! }), line) : line
        ));
  /** A point that no edit touched goes back as it was, not as near to that as two placements come. */
  const known = new Map<VectorNode, VectorNode>();
  const mirrored = isMirrored(matrix);
  const sides = ({ widths }: { widths?: readonly WidthStop[] | undefined }) => widths && { widths: mirrored ? mirroredStops(widths) : [...widths] };
  const lines = own.map(({ closed, nodes, ...line }: PathLine) => ({
    closed, ...sides(line),
    nodes: nodes.map((node) => {
      const placed = mapNode(node, (point) => applyMatrix(matrix, point));
      known.set(placed, node);
      return placed;
    })
  }));
  return {
    lines,
    close: (lines) => ({
      ...shape,
      geometry: {
        kind: 'path',
        subpaths: lines.map(({ closed, nodes, ...line }) => ({
          closed, ...sides(line), nodes: nodes.map((node) => known.get(node) ?? mapNode(node, (point) => applyMatrix(back, point)))
        }))
      }
    })
  };
}

/**
 * The same for the pen, which changes the line that text stands on too. That stays one line: the longest of those it is
 * cut into, by its points.
 */
export function openLine(shape: VectorShape): ReturnType<typeof openPath> {
  const { geometry } = shape;
  if (geometry.kind !== 'text' || !geometry.line) {
    return openPath(shape);
  }

  const { closed, nodes, ...held } = geometry.line;
  const path = openPath({ ...shape, geometry: { kind: 'path', subpaths: [{ closed, nodes }] } });
  return path && {
    lines: path.lines,
    close(lines) {
      const changed = path.close(lines).geometry;
      const [first, ...others] = changed.kind === 'path' ? changed.subpaths : [];
      const longest = others.reduce((best, line) => (best && best.nodes.length >= line.nodes.length ? best : line), first);
      return longest ? { ...shape, geometry: { ...geometry, line: { ...held, closed: longest.closed, nodes: longest.nodes } } } : shape;
    }
  };
}

/** The lines of `shapes` together, those that have none left out; see {@link openLine}. */
export function openPaths(shapes: readonly VectorShape[]): {
  lines: readonly PathLine[];
  /** The shapes with changed `lines`, as many as there were. One without points is gone, and so is a shape that has no other. */
  close: (lines: readonly PathLine[]) => { shapes: VectorShape[]; gone: string[] };
} | undefined {
  const opened = shapes.flatMap((shape) => { const own = openLine(shape); return own ? [{ shape, ...own }] : []; });
  return opened.length ? {
    lines: opened.flatMap(({ lines }) => lines),
    close(lines) {
      const changed: { shapes: VectorShape[]; gone: string[] } = { shapes: [], gone: [] };
      let from = 0;
      for (const { shape, lines: before, close } of opened) {
        const own = lines.slice(from, from += before.length);
        const left = own.filter(({ nodes }) => nodes.length);
        if (!left.length) {
          changed.gone.push(shape.id);
        } else if (own.some((line, index) => line !== before[index])) {
          changed.shapes.push(close(left));
        }
      }

      return changed;
    }
  } : undefined;
}

/** How many lines {@link openLine} finds in `shape`; none in one that it does not open. */
export function lineCount({ geometry, matrix }: VectorShape): number {
  return !invertMatrix(matrix) || (geometry.kind === 'text' && !geometry.line) ? 0 : geometry.kind === 'path' ? geometry.subpaths.length : 1;
}

/** `line` the other way round. */
export function reversed(line: PathLine): PathLine {
  const { closed, nodes, widths } = line;
  return {
    closed, ...(widths && { widths: turnedStops(widths, curveCount(line)) }),
    nodes: nodes.map(({ in: before, out: after, ...node }) => ({ ...node, ...(after && { in: after }), ...(before && { out: before }) })).reverse()
  };
}

/** How many curves `line` has; the one called `index` leaves the point of that index. */
export function curveCount({ closed, nodes }: PathLine): number {
  return nodes.length < 2 ? 0 : closed ? nodes.length : nodes.length - 1;
}

export function curveOf({ nodes }: PathLine, index: number): Curve {
  const [from, to] = [nodes[index]!, nodes[(index + 1) % nodes.length]!];
  return [from, from.out ?? from, to.in ?? to, to];
}

/** The point next to the one at `index` on `side`, or undefined at an end of the line. */
export function neighbour({ closed, nodes }: PathLine, index: number, side: Side): number | undefined {
  const next = index + (side === 'in' ? -1 : 1);
  return next >= 0 && next < nodes.length ? next : closed && nodes.length > 1 ? (next + nodes.length) % nodes.length : undefined;
}

export const opposite = (side: Side): Side => (side === 'in' ? 'out' : 'in');

/** Moves points, their handles with them. */
export function moveNodes(line: PathLine, moved: ReadonlySet<number>, dx: number, dy: number): PathLine {
  const nodes = line.nodes.map((node, index) =>
    (moved.has(index) ? mapNode(node, ({ x, y }) => ({ x: x + dx, y: y + dy })) : node));
  return tangent({ ...line, nodes }, [...moved].flatMap((index) => around(line, index)));
}

/** Moves a handle to `to`, or makes it there. The other handle of a smooth point turns along. */
export function pullHandle(line: PathLine, index: number, side: Side, to: Point): PathLine {
  const next = withNode(line, index, { ...line.nodes[index]!, [side]: to });
  return aligned(next, index, side);
}

/**
 * Where a handle at `to` goes on without a bend from what is on the other side of its point, a handle or a straight
 * line, when that is within `reach`; undefined otherwise, and at an end of the line.
 */
export function throughPoint(line: PathLine, index: number, side: Side, to: Point, reach: number): Point | undefined {
  const node = line.nodes[index]!;
  const direction = leaving(line, index, opposite(side));
  if (!direction) {
    return undefined;
  }

  const [dx, dy] = [to.x - node.x, to.y - node.y];
  const along = -(dx * direction.x + dy * direction.y);
  const across = Math.abs(dx * direction.y - dy * direction.x);
  return along > 0 && across <= reach ? { x: node.x - direction.x * along, y: node.y - direction.y * along } : undefined;
}

/**
 * Bends the curve called `index` so that its point at `t` moves by (dx, dy). The nearer end of the curve gives way
 * more, and a straight line gets handles.
 */
export function bendCurve(line: PathLine, index: number, t: number, dx: number, dy: number): PathLine {
  const [from, out, into, to] = withHandles(line, index);
  // Next to an end the handles would have to move without limit for the curve to follow.
  const at = Math.min(0.9, Math.max(0.1, t));
  const [a, b] = [3 * (1 - at) ** 2 * at, 3 * (1 - at) * at ** 2];
  const [first, second] = [a / (a * a + b * b), b / (a * a + b * b)];
  const end = (index + 1) % line.nodes.length;
  const bent = withNode(
    withNode(line, index, { ...from, out: { x: out.x + dx * first, y: out.y + dy * first } }),
    end, (node) => ({ ...node, in: { x: into.x + dx * second, y: into.y + dy * second } })
  );
  return end === index || to === from ? bent : aligned(aligned(bent, index, 'out'), end, 'in');
}

/** Puts a point on the curve called `index` at `t`, which leaves the line as it is. The point is the one after `index`. */
export function insertNode(line: PathLine, index: number, t: number): PathLine {
  const { widths } = line;
  return {
    ...withInserted(line, index, t),
    ...(widths && { widths: movedStops(widths, ({ at }) => (
      at <= index ? at : at >= index + 1 ? at + 1 : at <= index + t ? index + (at - index) / t : index + 1 + (at - index - t) / (1 - t)
    )) })
  };
}

function withInserted(line: PathLine, index: number, t: number): PathLine {
  const curve = curveOf(line, index);
  const end = (index + 1) % line.nodes.length;
  const [before, after] = splitCurve(curve, t);
  if (isStraight(line, index)) {
    const { x, y } = curvePoint([curve[0], mix(curve[0], curve[3], 1 / 3), mix(curve[0], curve[3], 2 / 3), curve[3]], t);
    return { ...line, nodes: line.nodes.toSpliced(index + 1, 0, { x, y }) };
  }

  const shorter = withNode(withNode(line, index, (node) => withHandle(node, 'out', before[1])), end, (node) => withHandle(node, 'in', after[2]));
  return { ...line, nodes: shorter.nodes.toSpliced(index + 1, 0, { ...after[0], in: before[2], out: after[1], smooth: true }) };
}

/**
 * Takes points away and lets what is left go where the line went, as near as one curve comes to it. Undefined when no
 * line is left.
 */
export function removeNodes(line: PathLine, removed: ReadonlySet<number>): PathLine | undefined {
  const left = line.nodes.flatMap((_, index) => (removed.has(index) ? [] : [index]));
  if (left.length < 2) {
    return undefined;
  }

  const nodes = left.map((index) => line.nodes[index]!);
  const joined: number[] = [];
  left.forEach((from, place) => {
    const to = left[(place + 1) % left.length]!;
    const last = place === left.length - 1;
    const curves = Array.from({ length: (to - from + line.nodes.length) % line.nodes.length }, (_, step) => (from + step) % line.nodes.length);
    if ((last && !line.closed) || curves.length < 2) {
      return;
    }

    const next = (place + 1) % left.length;
    const { out, into } = curves.every((curve) => isStraight(line, curve)) ? {} : fitted(line, curves);
    nodes[place] = withHandle(nodes[place]!, 'out', out);
    nodes[next] = withHandle(nodes[next]!, 'in', into);
    joined.push(place, next);
  });
  if (!line.closed) {
    // Nothing comes before the first point of an open line, or after its last.
    nodes[0] = withHandle(nodes[0]!, 'in', left[0] === 0 ? nodes[0]!.in : undefined);
    nodes[nodes.length - 1] = withHandle(nodes.at(-1)!, 'out', left.at(-1) === line.nodes.length - 1 ? nodes.at(-1)!.out : undefined);
  }

  return tangent({ closed: line.closed, nodes, ...(line.widths && { widths: leftWidths(line, left) }) }, joined);
}

/** The widths of `line` once only the points `left` are there: every one stays at its share of the way between two of them. */
export function leftWidths(line: PathLine, left: readonly number[]): WidthStop[] {
  const count = curveCount(line);
  const widths = createLineWidths(Array.from({ length: count }, (_, index) => ({ curve: evenCurve(line, index), from: index, to: index + 1 })), line.widths!, line.closed);
  const kept = line.closed ? left : left.slice(0, -1);
  const place = ({ at }: { at: number }) => {
    const length = widths.lengthAt(at);
    for (const [index, from] of kept.entries()) {
      const to = left[index + 1] ?? left[0]! + count;
      const [start, end] = [widths.lengthAt(from), to > count ? widths.whole + widths.lengthAt(to - count) : widths.lengthAt(to)];
      const along = length < start && line.closed ? length + widths.whole : length;
      if (along >= start && along <= end) {
        return index + (along - start) / (end - start || 1);
      }
    }
  };
  // What an open line loses at its ends takes its widths along; the new ends are as wide as the line was there.
  const ends = line.closed ? [] : [left[0]!, left.at(-1)!].map((at) => ({ at, ...widths.sides(at) }));
  return movedStops([...ends, ...line.widths!], place);
}

/** Whether a point can be moved along the line without changing it: it is an end, or the line goes through it unbent. */
export function canSlide(line: PathLine, index: number): boolean {
  if (neighbour(line, index, 'in') === undefined || neighbour(line, index, 'out') === undefined) {
    return line.nodes.length > 1;
  }

  const [before, after] = [leaving(line, index, 'in'), leaving(line, index, 'out')];
  return line.nodes.length > 2 && !!before && !!after && dot(before, after) < unbent;
}

/** Moves a point along the line to where that is nearest to `to`; an end makes the line shorter. See {@link canSlide}. */
export function slideNode(line: PathLine, index: number, to: Point): PathLine {
  const [previous, next] = [neighbour(line, index, 'in'), neighbour(line, index, 'out')];
  const sides = [
    ...(previous === undefined ? [] : [{ curve: previous, ...nearestOnCurve(evenCurve(line, previous), to) }]),
    ...(next === undefined ? [] : [{ curve: index, ...nearestOnCurve(evenCurve(line, index), to) }])
  ];
  const nearest = sides.reduce((best, side) => (side.distance < best.distance ? side : best));
  // A point does not come to lie on the one next to it.
  const t = Math.min(0.98, Math.max(0.02, nearest.t));
  const split = insertNode(line, nearest.curve, t);
  const added = nearest.curve + 1;
  const old = index >= added ? index + 1 : index;
  const shorter = removeNodes(split, new Set([old]))!;
  // The point stays the same one: a bend it has, and its place in the line.
  const place = old < added ? added - 1 : added;
  if (place === index) {
    return shorter;
  }

  const [turn, count] = [place - index, curveCount(shorter)];
  const { nodes, widths } = shorter;
  return {
    ...shorter, nodes: [...nodes.slice(turn), ...nodes.slice(0, turn)],
    ...(widths && { widths: movedStops(widths, ({ at }) => (((at - turn) % count) + count) % count) })
  };
}

/** The widths of a line that goes on from `first` with `second`, which begins where that ends. */
export function joinedWidths(first: PathLine, second: PathLine): Pick<PathLine, 'widths'> {
  const widths = joinedStops([first.widths, second.widths], [curveCount(first), curveCount(second)]);
  return widths ? { widths } : {};
}

/** What the point at `index` is. */
export function kindOf({ nodes }: PathLine, index: number): NodeKind {
  const { in: before, out: after, smooth } = nodes[index]!;
  return smooth ? 'smooth' : before || after ? 'corner' : 'sharp';
}

/**
 * Makes the point at `index` what `kind` says. A smooth one gets the handles it lacks, as long as they are on a circle
 * through the corners of a square; an end of the line has nothing to go through and only keeps or loses its handle.
 */
export function setKind(line: PathLine, index: number, kind: NodeKind): PathLine {
  const { in: before, out: after, smooth: _, corner, ...place } = line.nodes[index]!;
  // Only a bend can be rounded.
  const point = kind === 'smooth' ? place : { ...place, ...(corner && { corner }) };
  if (kind === 'sharp') {
    return tangent(withNode(line, index, point), around(line, index));
  }

  const own = { ...point, ...(before && { in: before }), ...(after && { out: after }) };
  const [previous, next] = [neighbour(line, index, 'in'), neighbour(line, index, 'out')];
  if (kind === 'corner' || previous === undefined || next === undefined) {
    return withNode(line, index, own);
  }

  // Without a handle it is the next point that counts, not what pulls the line there: then the order in which several
  // points are made smooth makes no difference.
  const [back, on] = [unit(point, before ?? line.nodes[previous]!), unit(point, after ?? line.nodes[next]!)];
  const between = { x: on.x - back.x, y: on.y - back.y };
  const length = Math.hypot(between.x, between.y);
  // A line that comes back the way it went turns around the point.
  const along = length > 1e-6 ? { x: between.x / length, y: between.y / length } : { x: -on.y, y: on.x };
  const reach = (handle: Point | undefined, to: number) => distanceBetween(point, handle ?? line.nodes[to]!) * (handle ? 1 : roundReach);
  const [behind, ahead] = [reach(before, previous), reach(after, next)];
  return withNode(line, index, {
    ...point, smooth: true,
    in: { x: point.x - along.x * behind, y: point.y - along.y * behind },
    out: { x: point.x + along.x * ahead, y: point.y + along.y * ahead }
  });
}

/** Whether the point at `index` is a bend between two curves, which can be rounded or cut. */
export function canRound(line: PathLine, index: number): boolean {
  const [before, after] = [leaving(line, index, 'in'), leaving(line, index, 'out')];
  return !line.nodes[index]!.smooth && neighbour(line, index, 'in') !== undefined && neighbour(line, index, 'out') !== undefined &&
    !!before && !!after && Math.abs(before.x * after.y - before.y * after.x) > 0.01;
}

/** Rounds or cuts the point at `index`, or changes how; without a radius it is a plain corner again. */
export function setCorner(line: PathLine, index: number, patch: { radius?: number; kind?: CornerKind }): PathLine {
  const { corner, ...node } = line.nodes[index]!;
  const next = { kind: 'round' as const, radius: 0, ...corner, ...patch };
  return withNode(line, index, next.radius > 0 ? { ...node, corner: next } : node);
}

/**
 * Where the middle of the circle that rounds the point at `index` lies, `least` or more away from the point, and which
 * way it goes for a larger one. `size` is the radius it has and `growth` how much that grows with the distance.
 */
export function cornerGrip(line: PathLine, index: number, least: number): { point: Point; direction: Point; away: number; size: number; growth: number } {
  const node = line.nodes[index]!;
  const [before, after] = [leaving(line, index, 'in')!, leaving(line, index, 'out')!];
  const arc: CornerArc | undefined = cornerArc(line, index);
  const middle = unit({ x: 0, y: 0 }, { x: before.x + after.x, y: before.y + after.y });
  const away = arc ? distanceBetween(node, arc.center) : 0;
  const direction = arc && away > least ? unit(node, arc.center) : middle;
  const reach = Math.max(least, away);
  return {
    point: { x: node.x + direction.x * reach, y: node.y + direction.y * reach }, direction, away, size: arc?.radius ?? 0,
    // Between straight lines the circle is as large as its distance times the sine of half of their angle.
    growth: arc && away ? arc.radius / away : Math.sqrt((1 - dot(before, after)) / 2)
  };
}

/** Whether nothing pulls the curve called `index`. */
export function isStraight(line: PathLine, index: number): boolean {
  return !line.nodes[index]!.out && !line.nodes[(index + 1) % line.nodes.length]!.in;
}

/** The curve called `index`, evenly paced where it is a straight line, so that its middle is at a half. */
export function evenCurve(line: PathLine, index: number): Curve {
  const [from, out, into, to] = withHandles(line, index);
  return [from, out, into, to];
}

/** An outline as a line of points. `smooth` says that every one of them has the outline go through it unbent. */
function outlineLine({ start, curves, closed }: Curves, smooth: boolean): PathLine {
  const nodes: VectorNode[] = [{ ...start }];
  // The sides of a box whose corners take all of its length are gone.
  for (const [out, into, end] of curves.filter(([, , end], index) => distanceBetween(end, index ? curves[index - 1]![2] : start) > 1e-9)) {
    const from = nodes.length - 1;
    nodes[from] = withHandle(nodes[from]!, 'out', out);
    nodes.push(withHandle({ x: end.x, y: end.y }, 'in', into));
  }

  if (closed && nodes.length > 1) {
    const { in: into } = nodes.pop()!;
    nodes[0] = withHandle(nodes[0]!, 'in', into);
  }

  return { closed, nodes: smooth ? nodes.map((node) => ({ ...node, smooth })) : nodes };
}

/** The handles of the curve called `index`, a third of the way in where it is a straight line. */
function withHandles(line: PathLine, index: number): Curve {
  const [from, out, into, to] = curveOf(line, index);
  return isStraight(line, index) ? [from, mix(from, to, 1 / 3), mix(from, to, 2 / 3), to] : [from, out, into, to];
}

/** The handles of one curve in place of several that follow each other. */
function fitted(line: PathLine, curves: readonly number[]): { out?: Point; into?: Point } {
  const points = curves.flatMap((index, place) => {
    const curve = evenCurve(line, index);
    return Array.from({ length: fitSteps + (place ? 0 : 1) }, (_, step) => curvePoint(curve, (step + (place ? 1 : 0)) / fitSteps));
  });
  const [first, end] = [curves[0]!, (curves.at(-1)! + 1) % line.nodes.length];
  const [out, into] = [leaving(line, first, 'out'), leaving(line, end, 'in')];
  if (!out || !into) {
    return {};
  }

  const curve = fitCurve(points, out, into);
  return { out: curve[1], into: curve[2] };
}

/** The unit vector along which the line leaves the point at `index` on `side`, or undefined where it ends. */
function leaving(line: PathLine, index: number, side: Side): Point | undefined {
  const node = line.nodes[index]!;
  const next = neighbour(line, index, side);
  if (next === undefined && !node[side]) {
    return undefined;
  }

  for (const to of [node[side], next === undefined ? undefined : line.nodes[next]![opposite(side)], next === undefined ? undefined : line.nodes[next]]) {
    const length = to ? distanceBetween(node, to) : 0;
    if (length > 1e-9) {
      return { x: (to!.x - node.x) / length, y: (to!.y - node.y) / length };
    }
  }
}

/** Has smooth points with one handle go on from the straight line on their other side, after that has moved. */
function tangent(line: PathLine, indices: readonly number[]): PathLine {
  return [...new Set(indices)].reduce((changed, index) => {
    const { in: before, out: after } = changed.nodes[index]!;
    return before && after ? changed : aligned(changed, index, before ? 'in' : 'out');
  }, line);
}

/**
 * A smooth point whose handle on `lead` was moved, with the line going through it unbent again: the other handle turns,
 * and without one the moved handle keeps to the straight line there.
 */
function aligned(line: PathLine, index: number, lead: Side): PathLine {
  const node = line.nodes[index]!;
  const other = opposite(lead);
  if (!node.smooth || !node[lead]) {
    return line;
  }

  const [moved, fixed] = node[other] ? [other, lead] as const : [lead, other] as const;
  const direction = leaving(line, index, fixed);
  if (!direction) {
    return line;
  }

  const length = distanceBetween(node, node[moved]!);
  return withNode(line, index, { ...node, [moved]: { x: node.x - direction.x * length, y: node.y - direction.y * length } });
}

/** The point at `index` and those next to it. */
function around(line: PathLine, index: number): number[] {
  return [index, neighbour(line, index, 'in'), neighbour(line, index, 'out')].filter((other) => other !== undefined);
}

function withNode(line: PathLine, index: number, next: VectorNode | ((node: VectorNode) => VectorNode)): PathLine {
  return { ...line, nodes: line.nodes.with(index, typeof next === 'function' ? next(line.nodes[index]!) : next) };
}

/** `node` with its handle on `side` at `to`, or without one there where it would lie on the point. */
export function withHandle(node: VectorNode, side: Side, to: Point | undefined): VectorNode {
  const { [side]: _, ...rest } = node;
  return to && distanceBetween(node, to) > 1e-9 ? { ...rest, [side]: to } : rest;
}

function mapNode({ x, y, in: before, out: after, smooth, corner }: VectorNode, place: (point: Point) => Point): VectorNode {
  return {
    ...place({ x, y }), ...(before && { in: place(before) }), ...(after && { out: place(after) }), ...(smooth && { smooth }), ...(corner && { corner })
  };
}

/** The unit vector from `from` towards `to`, or none for one point. */
function unit(from: Point, to: Point): Point {
  const length = distanceBetween(from, to) || 1;
  return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
}

function mix(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function dot(a: Point, b: Point) {
  return a.x * b.x + a.y * b.y;
}

export function distanceBetween(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** How long a handle is as a share of the way to the next point, for four in a square to make a circle. */
const roundReach = (4 / 3) * (Math.SQRT2 - 1) * Math.SQRT1_2;
/** The cosine between the two sides of a point under which the line counts as going through unbent, about a degree. */
const unbent = -0.9998;
/** Points that a curve is looked at before one is put in place of several. */
const fitSteps = 24;
