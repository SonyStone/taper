import { curvePoint, nearestOnCurve, splitCurve, type Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { placedOutline, type VectorNode, type VectorShape } from '@taperpaint/core/vectorShapes';
import type { Path } from 'path-bool';
import { withSmooth } from '../shapes';

/**
 * Cuts lines where they cross. Every line among `shapes` falls into pieces between its crossings with the others and
 * with itself; `sweep` and `touch` pick pieces, and `trim` takes the picked ones away. Lines that then end at the same
 * crossing and look alike become one, with a corner there. Text and shapes without a line have no part in it. What finds
 * crossings is loaded with the first call.
 */
export async function createTrimmer(shapes: readonly VectorShape[]) {
  const { pathCubicSegmentSelfIntersection, pathSegmentIntersection } = await import('path-bool');
  const lines = shapes.filter(({ geometry, stroke }) => stroke && geometry.kind !== 'text').flatMap(linesOf);
  const picked = new Set<string>();
  let last: Point | undefined;
  const meet = (a: Side, b: Side) => (apart(a, b) ? [] : pathSegmentIntersection(a.segment, b.segment, precision));

  lines.forEach((line, index) => {
    line.sides.forEach((side, at) => {
      if (side.segment[0] === 'C') {
        pathCubicSegmentSelfIntersection(side.segment)?.forEach((t) => line.cuts.push(at + t));
      }

      for (const other of lines.slice(index)) {
        other.sides.forEach((crossing, place) => {
          if (other === line && place <= at) {
            return;
          }

          for (const [t, s] of meet(side, crossing)) {
            // Sides that follow each other always meet there.
            const next = other === line && (place === at + 1 ? t > 1 - onEnd && s < onEnd : line.closed && at === 0 && place === line.sides.length - 1 && t < onEnd && s > 1 - onEnd);
            if (!next) {
              line.cuts.push(at + t);
              other.cuts.push(place + s);
            }
          }
        });
      }
    });
  });
  // An end that lies on another line, or on another side of its own, cuts that, also where rounding leaves it a little short of it.
  for (const line of lines.filter(({ closed }) => !closed)) {
    for (const [own, end] of [[0, line.sides[0]!.curve[0]], [line.sides.length - 1, line.sides.at(-1)!.curve[3]]] as const) {
      for (const other of lines) {
        other.sides.forEach((side, at) => {
          if (!(other === line && at === own) && !apart(side, sideOf([end, end, end, end]), together)) {
            const { t, distance } = nearestOnCurve(side.curve, end);
            if (distance < together) {
              other.cuts.push(at + t);
            }
          }
        });
      }
    }
  }

  for (const line of lines) {
    const whole = line.sides.length;
    const sorted = line.cuts.map((cut) => (line.closed ? cut % whole : cut)).sort((a, b) => a - b)
      // A line that only reaches another is not cut at its end.
      .filter((cut) => line.closed || !(near(placeAt(line, cut), placeAt(line, 0)) && cut < 1) && !(near(placeAt(line, cut), placeAt(line, whole)) && cut > whole - 1));
    line.cuts = sorted.filter((cut, index) => !index || cut - sorted[index - 1]! > 0.5 || !near(placeAt(line, cut), placeAt(line, sorted[index - 1]!)));
    if (line.closed && line.cuts.length > 1 && line.cuts[0]! + whole - line.cuts.at(-1)! < 0.5 && near(placeAt(line, line.cuts[0]!), placeAt(line, line.cuts.at(-1)!))) {
      line.cuts.pop();
    }
  }

  return {
    /** Goes on with the sweep to `point`, picking every piece on the way. */
    sweep(point: Point) {
      if (last && (last.x !== point.x || last.y !== point.y)) {
        const way = sideOf([last, last, point, point]);
        for (const line of lines) {
          line.sides.forEach((side, at) => meet(way, side).forEach(([, t]) => pick(line, at + t)));
        }
      }

      last = point;
    },
    /** Picks the piece nearest to `point`, within `reach`. */
    touch(point: Point, reach: number) {
      let best: { line: Line; at: number; distance: number } | undefined;
      for (const line of lines) {
        line.sides.forEach(({ curve }, at) => {
          const { t, distance } = nearestOnCurve(curve, point);
          if (distance <= reach && !(best && best.distance <= distance)) {
            best = { line, at: at + t, distance };
          }
        });
      }

      if (best) {
        pick(best.line, best.at);
      }
    },
    /** The picked pieces as curves. */
    picked: (): Curve[][] => lines.flatMap((line, index) =>
      piecesOf(line).flatMap(([from, to], piece) => (picked.has(`${index} ${piece}`) ? [slice(line, from, to)] : []))),
    /** The shapes to take away and those to put there; one that keeps its name is what is left of that. Undefined for no change. */
    trim(): { ids: string[]; shapes: VectorShape[] } | undefined {
      if (!picked.size) {
        return undefined;
      }

      const touched = new Set(lines.filter((_, index) => piecesOf(lines[index]!).some((_, piece) => picked.has(`${index} ${piece}`))).map(({ shape }) => shape));
      const runs: Run[] = [];
      const whole = new Map<VectorShape, VectorNode[][]>();
      lines.forEach((line, index) => {
        if (!touched.has(line.shape)) {
          // A line of its own may be gone on with where one that is cut now ends.
          if (!line.closed && line.alone) {
            runs.push({ shape: line.shape, nodes: nodesOf(line.sides.map(({ curve }) => curve), false), closed: false, cut: [false, false], untouched: true });
          }

          return;
        }

        const pieces = piecesOf(line);
        const kept = pieces.map((_, piece) => !picked.has(`${index} ${piece}`));
        if (kept.every((one) => one)) {
          const curves = line.sides.map(({ curve }) => curve);
          runs.push({ shape: line.shape, nodes: nodesOf(curves, line.closed), closed: line.closed, cut: [false, false], together: true });
          return;
        }

        // A closed line is looked at from a piece that goes, so that what is left does not run over its start.
        const first = line.closed ? kept.indexOf(false) : 0;
        let run: [number, number] | undefined;
        const end = () => {
          if (run) {
            const [from, to] = run;
            const curves = slice(line, from, to);
            runs.push({
              shape: line.shape, nodes: nodesOf(curves, false), closed: false,
              cut: [line.closed || from > 0, line.closed || to < line.sides.length]
            });
          }

          run = undefined;
        };
        pieces.forEach((_, step) => {
          const piece = (first + step) % pieces.length;
          const [from, to] = pieces[piece]!;
          const around = piece < first ? line.sides.length : 0;
          if (!kept[piece]) {
            end();
          } else if (run) {
            run[1] = to + around;
          } else {
            run = [from + around, to + around];
          }
        });
        end();
      });

      join(runs);
      const ids = new Set([...touched].map(({ id }) => id));
      const result: VectorShape[] = [];
      const named = new Set<string>();
      for (const run of runs) {
        if (run.untouched) {
          continue;
        }

        ids.add(run.shape.id);
        if (run.together) {
          // Lines of one shape that nothing was cut from stay one shape.
          whole.set(run.shape, [...(whole.get(run.shape) ?? []), run.nodes]);
        }
      }

      for (const [shape, all] of whole) {
        const closed = runs.filter((run) => run.shape === shape && run.together).map((run) => run.closed);
        result.push(shapeOf(shape, shape.id, all.map((nodes, index) => ({ nodes, closed: closed[index]! }))));
        named.add(shape.id);
      }

      for (const { shape, nodes, closed, untouched, together } of runs) {
        if (!untouched && !together) {
          result.push(shapeOf(shape, named.has(shape.id) ? crypto.randomUUID() : shape.id, [{ nodes, closed }]));
          named.add(shape.id);
        }
      }

      for (const run of runs) {
        run.joined?.forEach((id) => ids.add(id));
      }

      return { ids: [...ids], shapes: result };
    }
  };

  function pick(line: Line, at: number) {
    const pieces = piecesOf(line);
    const place = line.closed && line.cuts.length && at < pieces[0]![0] ? at + line.sides.length : at;
    const piece = pieces.findIndex(([from, to]) => place >= from && place <= to);
    if (piece >= 0) {
      picked.add(`${lines.indexOf(line)} ${piece}`);
    }
  }
}

export type Trimmer = Awaited<ReturnType<typeof createTrimmer>>;

/** One side of a line: its curve, evenly paced where it is straight, as the crossings are found with it. */
type Side = { curve: Curve; segment: Path[number]; left: number; top: number; right: number; bottom: number };
/** A line of a shape. `cuts` are its crossings, each the index of a side and how far along that. `alone` is the only one of its shape. */
type Line = { shape: VectorShape; sides: Side[]; closed: boolean; alone: boolean; cuts: number[] };
/** What is left of a line. `cut` says which of its ends are new, and `joined` which shapes went into it. */
type Run = {
  shape: VectorShape; nodes: VectorNode[]; closed: boolean; cut: [boolean, boolean];
  /** Nothing was cut from its shape, or not from this line of it. */
  untouched?: boolean; together?: boolean; joined?: string[];
};

function linesOf(shape: VectorShape): Line[] {
  const outlines = placedOutline(shape).filter(({ curves }) => curves.length);
  return outlines.map(({ start, curves, closed }) => {
    let from = start;
    const sides = curves.map(([out, into, to]) => {
      const side = sideOf([from, out, into, to]);
      from = to;
      return side;
    }).filter(({ left, right, top, bottom }) => right > left || bottom > top);
    return { shape, sides, closed, alone: outlines.length === 1, cuts: [] };
  });
}

function sideOf(curve: Curve): Side {
  const [from, out, into, to] = curve;
  const straight = same(from, out) && same(into, to);
  const along = (share: number) => ({ x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share });
  const pair = ({ x, y }: Point): [number, number] => [x, y];
  const [xs, ys] = [curve.map(({ x }) => x), curve.map(({ y }) => y)];
  return {
    curve: straight ? [from, along(1 / 3), along(2 / 3), to] : curve,
    segment: straight ? ['L', pair(from), pair(to)] : ['C', pair(from), pair(out), pair(into), pair(to)],
    left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys)
  };
}

function apart(a: Side, b: Side, by = 0) {
  return a.left > b.right + by || b.left > a.right + by || a.top > b.bottom + by || b.top > a.bottom + by;
}

function placeAt({ sides }: Line, at: number): Point {
  const side = Math.min(Math.floor(at), sides.length - 1);
  return curvePoint(sides[side]!.curve, at - side);
}

/** The pieces between the crossings of `line`; on a closed one the last goes on over its start. */
function piecesOf({ closed, cuts, sides }: Line): [number, number][] {
  if (!cuts.length) {
    return [[0, sides.length]];
  }

  return closed
    ? cuts.map((cut, index) => [cut, cuts[index + 1] ?? cuts[0]! + sides.length])
    : [0, ...cuts].map((cut, index) => [cut, cuts[index] ?? sides.length]);
}

/** The curves of `line` between two places, the second of which may lie past its start again. */
function slice({ sides }: Line, from: number, to: number): Curve[] {
  const curves: Curve[] = [];
  for (let side = Math.floor(from); side < to; side++) {
    const { curve, segment } = sides[side % sides.length]!;
    const [begin, end] = [Math.max(0, from - side), Math.min(1, to - side)];
    if (end - begin <= onEnd) {
      continue;
    }

    const shorter = end < 1 ? splitCurve(curve, end)[0] : curve;
    const [start, out, into, stop] = begin > 0 ? splitCurve(shorter, begin / end)[1] : shorter;
    curves.push(segment[0] === 'L' ? [start, start, stop, stop] : [start, out, into, stop]);
  }

  return curves;
}

function nodesOf(curves: readonly Curve[], closed: boolean): VectorNode[] {
  const nodes: VectorNode[] = [place(curves[0]![0])];
  for (const [from, out, into, to] of curves) {
    const [bends, comes] = isLine([from, out, into, to]) ? [false, false] : [!same(from, out), !same(into, to)];
    nodes[nodes.length - 1] = { ...nodes.at(-1)!, ...(bends && { out: place(out) }) };
    nodes.push({ ...place(to), ...(comes && { in: place(into) }) });
  }

  if (closed) {
    const { in: into } = nodes.pop()!;
    nodes[0] = { ...nodes[0]!, ...(into && { in: into }) };
  }

  return withSmooth(nodes, closed);
}

/** Whether nothing bends `curve`, however its handles lie on it. */
function isLine([from, out, into, to]: Curve) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return [out, into].every((point) => Math.abs((point.x - from.x) * (to.y - from.y) - (point.y - from.y) * (to.x - from.x)) <= 1e-9 * length * length);
}

/** Makes one line of runs that end at the same place, one of them newly, and look alike. */
function join(runs: Run[]) {
  for (let found = true; found;) {
    found = false;
    for (const [index, run] of runs.entries()) {
      if (run.closed) {
        continue;
      }

      const other = runs.findIndex((other, place) => place > index && !other.closed && alike(run.shape, other.shape) && meets(run, other));
      if (other > 0) {
        const [taken] = runs.splice(other, 1);
        runs[index] = joined(run, taken!);
        found = true;
        break;
      }

      if (run.nodes.length > 2 && (run.cut[0] || run.cut[1]) && near(run.nodes[0]!, run.nodes.at(-1)!)) {
        const { in: into } = run.nodes.at(-1)!;
        const [first, ...others] = run.nodes.slice(0, -1);
        runs[index] = { ...run, closed: true, nodes: [{ ...first!, ...(into && { in: into }) }, ...others] };
        found = true;
        break;
      }
    }
  }

  function meets(a: Run, b: Run) {
    return ends(a).some((one) => ends(b).some((other) => (one.cut || other.cut) && near(one.node, other.node)));
  }

  function joined(a: Run, b: Run): Run {
    const [first, last] = ends(a);
    const atEnd = ends(b).some((other) => (last!.cut || other.cut) && near(last!.node, other.node));
    const head = atEnd ? a : turned(a);
    const to = atEnd ? last! : first!;
    const [begins] = ends(b);
    const tail = (to.cut || begins!.cut) && near(to.node, begins!.node) ? b : turned(b);
    const [{ in: _, ...start }, ...others] = tail.nodes as [VectorNode, ...VectorNode[]];
    const end = head.nodes.at(-1)!;
    const shape = a.untouched && !b.untouched ? b.shape : a.shape;
    return {
      shape, closed: false, cut: [head.cut[0], tail.cut[1]], joined: [...(a.joined ?? []), ...(b.joined ?? []), a.shape.id, b.shape.id],
      nodes: [...head.nodes.slice(0, -1), { ...place(end), ...(end.in && { in: end.in }), ...(start.out && { out: start.out }) }, ...others]
    };
  }

  function ends({ nodes, cut }: Run) {
    return [{ node: nodes[0]!, cut: cut[0] }, { node: nodes.at(-1)!, cut: cut[1] }];
  }

  function turned(run: Run): Run {
    return {
      ...run, cut: [run.cut[1], run.cut[0]],
      nodes: run.nodes.map(({ in: before, out: after, ...node }) => ({ ...node, ...(after && { in: after }), ...(before && { out: before }) })).reverse()
    };
  }
}

/** Whether two shapes are painted the same, so that a line of both would look as they do. */
function alike(a: VectorShape, b: VectorShape) {
  return a.fill === b.fill && a.opacity === b.opacity && a.stroke!.color === b.stroke!.color && a.stroke!.width === b.stroke!.width &&
    a.stroke!.cap === b.stroke!.cap && a.stroke!.join === b.stroke!.join;
}

function shapeOf({ geometry: _, ...paint }: VectorShape, id: string, lines: { nodes: VectorNode[]; closed: boolean }[]): VectorShape {
  const { x, y } = lines[0]!.nodes[0]!;
  const local = (point: Point) => ({ x: point.x - x, y: point.y - y });
  return {
    ...paint, id, matrix: [1, 0, 0, 1, x, y],
    geometry: {
      kind: 'path',
      subpaths: lines.map(({ nodes, closed }) => ({
        closed, nodes: nodes.map((node) => ({ ...node, ...local(node), ...(node.in && { in: local(node.in) }), ...(node.out && { out: local(node.out) }) }))
      }))
    }
  };
}

function place({ x, y }: Point): Point {
  return { x, y };
}

function same(a: Point, b: Point) {
  return Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
}

/** Whether two ends come from the same crossing, which is found on each line for itself. */
function near(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y) < together;
}

/** Pixels within which two crossings are one, far less than shows and more than two calculations differ by. */
const together = 0.02;

/** The share of a side that is as good as its end. */
const onEnd = 1e-5;
/** How exactly crossings are found, as path-bool does by default. */
const precision = { point: 1e-6, linear: 1e-4, param: 1e-8, collinear: 0 };
