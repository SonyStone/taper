import { curvePoint, nearestOnCurve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { canRound, cornerGrip, curveCount, curveOf, distanceBetween, evenCurve, neighbour, opposite, type PathLine, type Side } from './pathEdit';

/** A point of a path: which of its lines, and which point of that. */
export type NodeRef = { line: number; node: number };
/** Something picked to be changed: a point, or one of its handles. */
export type Handhold = NodeRef & { part: 'point' | Side };
/** The end of an open line that the next press goes on from. */
export type Tail = { line: number; end: 'first' | 'last' };

/** What a press takes hold of. A `ghost` is a handle that the point does not have yet, and a `corner` the grip of its round. */
export type Hit =
  | ({ kind: 'node' | 'close' | 'corner' } & NodeRef)
  | ({ kind: 'handle' | 'ghost'; side: Side } & NodeRef)
  | { kind: 'curve'; line: number; curve: number; t: number; point: Point };

/** A path with what is picked of it, and where drawing goes on. */
export type PickedPath = { lines: readonly PathLine[]; picks: readonly Handhold[]; tail?: Tail };

/** A handle that shows, and where. */
export type ShownHandle = NodeRef & { side: Side; point: Point };

/** What of `path` lies within `reach` of `point`: a point, then its handles, then the line. */
export function hitAt(path: PickedPath, point: Point, reach: number, scale: number): Hit | undefined {
  const { lines, tail } = path;
  const near = <Found extends { point: Point }>(found: readonly Found[]) =>
    found.map((one) => ({ one, distance: distanceBetween(one.point, point) }))
      .filter(({ distance }) => distance <= reach)
      .reduce<{ one: Found; distance: number } | undefined>((best, next) => (best && best.distance <= next.distance ? best : next), undefined);

  const node = near(lines.flatMap(({ nodes }, line) => nodes.map((point, node) => ({ line, node, point }))));
  const handle = near(shownHandles(path).map((shown) => ({ ...shown, kind: 'handle' as const })));
  const ghost = near(ghostHandles(path, scale).map((shown) => ({ ...shown, kind: 'ghost' as const })));
  // A handle close to its point can be taken from its far side.
  const pulled = handle ?? ghost;
  if (node && !(pulled && pulled.distance < node.distance)) {
    const { line, node: index } = node.one;
    return { kind: tail && closes(lines, tail, node.one) ? 'close' : 'node', line, node: index };
  }

  if (pulled) {
    const { kind, line, node, side } = pulled.one;
    return { kind, line, node, side };
  }

  const grip = near(cornerGrips(path, scale));
  if (grip) {
    const { line, node } = grip.one;
    return { kind: 'corner', line, node };
  }

  // While a line is drawn a press beside its points places the next one, also over the line itself.
  return tail ? undefined : curveAt(lines, point, reach);
}

/** The handles that show: those of the picked points, and those that pull the same curves from their other ends. */
export function shownHandles({ lines, picks, tail }: PickedPath): ShownHandle[] {
  const shown = new Map<string, ShownHandle>();
  const show = (line: number, node: number, side: Side) => {
    const point = lines[line]!.nodes[node]![side];
    if (point) {
      shown.set(`${line} ${node} ${side}`, { line, node, side, point });
    }
  };
  for (const { line, node } of [...picks, ...(tail ? [tailNode(lines, tail)] : [])]) {
    for (const side of ['in', 'out'] as const) {
      show(line, node, side);
      const next = neighbour(lines[line]!, node, side);
      if (next !== undefined) {
        show(line, next, opposite(side));
      }
    }
  }

  return [...shown.values()];
}

/** Where picked points could get a handle: a third along the line towards the next point, where there is room for it. */
export function ghostHandles({ lines, picks, tail }: PickedPath, scale: number): ShownHandle[] {
  if (tail) {
    return [];
  }

  return picks.filter(({ part }) => part === 'point').flatMap(({ line, node }) => (['in', 'out'] as const).flatMap((side) => {
    const own = lines[line]!;
    const next = neighbour(own, node, side);
    if (next === undefined || own.nodes[node]![side] || distanceBetween(own.nodes[node]!, own.nodes[next]!) * scale < roomyCurve) {
      return [];
    }

    const point = side === 'out' ? curvePoint(evenCurve(own, node), 1 / 3) : curvePoint(evenCurve(own, next), 2 / 3);
    return [{ line, node, side, point }];
  }));
}

/** The grips of the picked bends, in the middle of their rounds or where a round would begin. */
export function cornerGrips({ lines, picks, tail }: PickedPath, scale: number): (NodeRef & { point: Point })[] {
  return tail ? [] : picks.filter(({ line, node, part }) => part === 'point' && canRound(lines[line]!, node))
    .map(({ line, node }) => ({ line, node, point: cornerGrip(lines[line]!, node, gripDistance / scale).point }));
}

/** CSS pixels from a bend to the grip of its round, at least. */
export const gripDistance = 26;

/** The point `tail` goes on from. */
export function tailNode(lines: readonly PathLine[], { line, end }: Tail): NodeRef {
  return { line, node: end === 'first' ? 0 : lines[line]!.nodes.length - 1 };
}

/** The end of an open line that `at` is, if it is one. */
export function endAt(lines: readonly PathLine[], { line, node }: NodeRef): Tail | undefined {
  const { closed, nodes } = lines[line]!;
  return closed || (node > 0 && node < nodes.length - 1) ? undefined : { line, end: node === 0 && nodes.length > 1 ? 'first' : 'last' };
}

/** Whether going on from `tail` to the point at `at` closes the line around something. */
function closes(lines: readonly PathLine[], tail: Tail, at: NodeRef): boolean {
  const { nodes } = lines[tail.line]!;
  const other = tailNode(lines, { ...tail, end: tail.end === 'first' ? 'last' : 'first' });
  return at.line === other.line && at.node === other.node && (nodes.length > 2 || (nodes.length === 2 && !!(nodes[0]!.out || nodes[1]!.in)));
}

function curveAt(lines: readonly PathLine[], point: Point, reach: number): Hit | undefined {
  let best: { hit: Hit; distance: number } | undefined;
  lines.forEach((own, line) => {
    for (let curve = 0; curve < curveCount(own); curve++) {
      // A curve stays within the box of its points.
      const corners = curveOf(own, curve);
      const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
      if (
        point.x < Math.min(...xs) - reach || point.x > Math.max(...xs) + reach ||
        point.y < Math.min(...ys) - reach || point.y > Math.max(...ys) + reach
      ) {
        continue;
      }

      const { t, point: on, distance } = nearestOnCurve(evenCurve(own, curve), point);
      if (distance <= reach && !(best && best.distance <= distance)) {
        best = { hit: { kind: 'curve', line, curve, t, point: on }, distance };
      }
    }
  });
  return best?.hit;
}

/** CSS pixels between two points that leave room for a handle to pull out between them. */
const roomyCurve = 72;
