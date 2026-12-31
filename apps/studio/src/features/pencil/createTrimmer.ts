import { curvePoint, nearestOnCurve, splitCurve, type Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { sameValue } from '@taperpaint/core/sameValue';
import { samePaint } from '@taperpaint/core/vectorPaint';
import type { LineBrush } from '@taperpaint/core/vectorBrush';
import { placedLines, placedPaint, type ShapePaint, type VectorNode, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createLineWidths, joinedStops, linePart, movedStops, turnedStops, type LinePart, type LineWidths, type WidthStop } from '@taperpaint/core/vectorWidths';
import { loadGeometry } from '@taperpaint/geometry';
import { withSmooth } from '../shapes';

/**
 * Cuts lines where they cross. Every line among `shapes` falls into pieces between its crossings with the others and
 * with itself; `sweep` and `touch` pick pieces, and `trim` takes the picked ones away. Lines that then end at the same
 * crossing and look alike become one, with a corner there. Text and shapes without a line have no part in it. What finds
 * crossings is loaded with the first call.
 */
export async function createTrimmer(shapes: readonly VectorShape[]) {
  const { crossings, crossingsWith } = await loadGeometry();
  const lines = shapes.filter(({ geometry, stroke }) => stroke && geometry.kind !== 'text').flatMap(linesOf);
  const picked = new Set<string>();
  let last: Point | undefined;
  const all = lines.flatMap((line) => line.sides.map((side, at) => ({ line, side, at })));
  for (const { one, at: t, other, there: s } of crossings(all.map(({ side }) => side.curve))) {
    const [a, b] = [all[one]!, all[other]!];
    const point = curvePoint(a.side.curve, t);
    // Sides that follow each other always meet there.
    if (a.line !== b.line || one === other || !(leads(a.line, a.at, b.at, point) || leads(a.line, b.at, a.at, point))) {
      a.line.cuts.push(a.at + t);
      b.line.cuts.push(b.at + s);
    }
  }

  // An end that lies on another line, or on another side of its own, cuts that, also where rounding leaves it a little short of it.
  for (const line of lines.filter(({ closed }) => !closed)) {
    for (const [own, end] of [[0, line.sides[0]!.curve[0]], [line.sides.length - 1, line.sides.at(-1)!.curve[3]]] as const) {
      for (const other of lines) {
        other.sides.forEach((side, at) => {
          if (!(other === line && at === own) && !apart(side, sideOf(linePart([end, end, end, end], 0, 1)), together)) {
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
        const way = sideOf(linePart([last, last, point, point], 0, 1));
        const near = all.filter(({ side }) => !apart(way, side));
        for (const { other, there } of crossingsWith(way.curve, near.map(({ side }) => side.curve))) {
          pick(near[other]!.line, near[other]!.at + there);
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
      const whole = new Map<VectorShape, Rest[]>();
      lines.forEach((line, index) => {
        if (!touched.has(line.shape)) {
          // A line of its own may be gone on with where one that is cut now ends.
          if (!line.closed && line.alone) {
            runs.push({ shape: line.shape, ...rest(line, 0, line.sides.length, false), cut: [false, false], untouched: true });
          }

          return;
        }

        const pieces = piecesOf(line);
        const kept = pieces.map((_, piece) => !picked.has(`${index} ${piece}`));
        if (kept.every((one) => one)) {
          runs.push({ shape: line.shape, ...rest(line, 0, line.sides.length, line.closed), cut: [false, false], together: true });
          return;
        }

        // A closed line is looked at from a piece that goes, so that what is left does not run over its start.
        const first = line.closed ? kept.indexOf(false) : 0;
        let run: [number, number] | undefined;
        const end = () => {
          if (run) {
            const [from, to] = run;
            runs.push({
              shape: line.shape, ...rest(line, from, to, false),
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
          whole.set(run.shape, [...(whole.get(run.shape) ?? []), run]);
        }
      }

      for (const [shape, all] of whole) {
        result.push(shapeOf(shape, shape.id, all));
        named.add(shape.id);
      }

      for (const run of runs) {
        const { shape, untouched, together } = run;
        if (!untouched && !together) {
          result.push(shapeOf(shape, named.has(shape.id) ? crypto.randomUUID() : shape.id, [run]));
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

/** One side of a line: its curve, evenly paced where it is `straight`. */
type Side = { curve: Curve; /** The places of the line's own curves it goes between. */ from: number; to: number; straight?: true; left: number; top: number; right: number; bottom: number };
/** A line of a shape. `cuts` are its crossings, each the index of a side and how far along that. `alone` is the only one of its shape. */
type Line = { shape: VectorShape; sides: Side[]; closed: boolean; alone: boolean; cuts: number[]; widths?: { stops: readonly WidthStop[]; along: LineWidths } };
/** A line as it is put back. */
type Rest = { nodes: VectorNode[]; closed: boolean; widths?: WidthStop[] };
/** What is left of a line. `cut` says which of its ends are new, and `joined` which shapes went into it. */
type Run = Rest & {
  shape: VectorShape; cut: [boolean, boolean];
  /** Nothing was cut from its shape, or not from this line of it. */
  untouched?: boolean; together?: boolean; joined?: string[];
};

function linesOf(shape: VectorShape): Line[] {
  const all = placedLines(shape).filter(({ parts }) => parts.length);
  return all.map(({ parts, closed, widths }) => {
    const sides = parts.map(sideOf).filter(({ left, right, top, bottom }) => Math.max(right - left, bottom - top) > 1e-9);
    return {
      shape, sides, closed, alone: all.length === 1, cuts: [], ...(widths && { widths: { stops: widths, along: createLineWidths(parts, widths, closed) } })
    };
  }).filter(({ sides }) => sides.length);
}

function sideOf(part: LinePart): Side {
  const { curve } = part;
  const [xs, ys] = [curve.map(({ x }) => x), curve.map(({ y }) => y)];
  return {
    ...part, left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys)
  };
}

function apart(a: Side, b: Side, by = 0) {
  return a.left > b.right + by || b.left > a.right + by || a.top > b.bottom + by || b.top > a.bottom + by;
}

function placeAt({ sides }: Line, at: number): Point {
  const side = Math.min(Math.floor(at), sides.length - 1);
  return curvePoint(sides[side]!.curve, at - side);
}

/** Whether `line` goes on from one of its sides to another at `point`, with nothing but specks between them. */
function leads({ sides, closed }: Line, from: number, to: number, point: Point) {
  for (let at = from; near(sides[at]!.curve[3], point);) {
    at = (at + 1) % sides.length;
    if (at === 0 && !closed) {
      return false;
    }

    if (at === to) {
      return true;
    }

    const { left, top, right, bottom } = sides[at]!;
    if (Math.max(right - left, bottom - top) > together) {
      return false;
    }
  }

  return false;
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
    const { curve, straight } = sides[side % sides.length]!;
    const [begin, end] = [Math.max(0, from - side), Math.min(1, to - side)];
    if (end - begin <= onEnd) {
      continue;
    }

    const shorter = end < 1 ? splitCurve(curve, end)[0] : curve;
    const [start, out, into, stop] = begin > 0 ? splitCurve(shorter, begin / end)[1] : shorter;
    curves.push(straight ? [start, start, stop, stop] : [start, out, into, stop]);
  }

  return curves;
}

/** `line` between two places of it as a line of its own, or all of it, which may be `closed`. */
function rest(line: Line, from: number, to: number, closed: boolean): Rest {
  const curves = slice(line, from, to);
  return { nodes: nodesOf(curves, closed), closed, ...(line.widths && { widths: widthsOf(line, line.widths, from, to, closed) }) };
}

/** The widths of that part of a line, by the curves that `slice` makes of it. An open one is as wide at its ends as the line was there. */
function widthsOf({ sides }: Line, { stops, along }: NonNullable<Line['widths']>, from: number, to: number, closed: boolean): WidthStop[] {
  const kept: { low: number; high: number }[] = [];
  for (let side = Math.floor(from); side < to; side++) {
    const own = sides[side % sides.length]!;
    const [begin, end] = [Math.max(0, from - side), Math.min(1, to - side)];
    if (end - begin > onEnd) {
      kept.push({ low: own.from + (own.to - own.from) * begin, high: own.from + (own.to - own.from) * end });
    }
  }

  const count = Math.round(sides.at(-1)!.to - sides[0]!.from);
  const inside = stops.flatMap((stop) => kept.flatMap(({ low, high }, index) => {
    // A corner over the first point of a closed line begins before it.
    const at = [stop.at, stop.at - count].find((at) => at >= low && at <= high);
    return at === undefined ? [] : [{ ...stop, at: index + (at - low) / (high - low) }];
  }));
  const ends = closed ? [] : [{ at: 0, ...along.sides(kept[0]!.low) }, { at: kept.length, ...along.sides(kept.at(-1)!.high) }];
  return movedStops([...ends, ...inside], ({ at }) => at);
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
    const widths = joinedStops([head.widths, tail.widths], [head.nodes.length - 1, tail.nodes.length - 1]);
    return {
      shape, closed: false, ...(widths && { widths }), cut: [head.cut[0], tail.cut[1]], joined: [...(a.joined ?? []), ...(b.joined ?? []), a.shape.id, b.shape.id],
      nodes: [...head.nodes.slice(0, -1), { ...place(end), ...(end.in && { in: end.in }), ...(start.out && { out: start.out }) }, ...others]
    };
  }

  function ends({ nodes, cut }: Run) {
    return [{ node: nodes[0]!, cut: cut[0] }, { node: nodes.at(-1)!, cut: cut[1] }];
  }

  function turned(run: Run): Run {
    return {
      ...run, cut: [run.cut[1], run.cut[0]], ...(run.widths && { widths: turnedStops(run.widths, run.nodes.length - 1) }),
      nodes: run.nodes.map(({ in: before, out: after, ...node }) => ({ ...node, ...(after && { in: after }), ...(before && { out: before }) })).reverse()
    };
  }
}

/** Whether two shapes are painted the same, so that a line of both would look as they do. */
function alike(a: VectorShape, b: VectorShape) {
  const [one, other] = [placedPaint(a), placedPaint(b)];
  // How the pen went that drew a stroke is not how its brush looks.
  const look = ({ settings, images, keepsAlpha, mixer }: LineBrush) => ({ settings, images, keepsAlpha, mixer });
  const rest = ({ stroke, ...paint }: ShapePaint) => ({ ...paint, fill: undefined, stroke: { ...stroke, color: undefined, brush: stroke?.brush && look(stroke.brush) } });
  return samePaint(one.fill, other.fill) && samePaint(one.stroke?.color, other.stroke?.color) && sameValue(rest(one), rest(other));
}

function shapeOf(shape: VectorShape, id: string, lines: readonly Rest[]): VectorShape {
  const { x, y } = lines[0]!.nodes[0]!;
  const local = (point: Point) => ({ x: point.x - x, y: point.y - y });
  return {
    ...placedPaint(shape), id, matrix: [1, 0, 0, 1, x, y],
    geometry: {
      kind: 'path',
      subpaths: lines.map(({ nodes, closed, widths }) => ({
        closed, ...(widths && { widths }), nodes: nodes.map((node) => ({ ...node, ...local(node), ...(node.in && { in: local(node.in) }), ...(node.out && { out: local(node.out) }) }))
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
