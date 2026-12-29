import { curvePoint, isStraightCurve, nearestOnCurve, splitCurve, type Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import type { Contour, Geometry } from '@taperpaint/geometry';

/** Curves that follow each other, the last one back to the first if `closed`. */
export type DividingLine = { curves: readonly Curve[]; closed: boolean };

/**
 * The areas that `lines` divide a drawing into: each is what a point can reach without going over a line, if that ends
 * somewhere. An open end that lies up to `gap` short of an end or of another line counts as joined to it by a straight
 * line, unless its line already crosses something within that distance of the end. What hangs into an area without
 * dividing it leaves no trace in its outline.
 *
 * Lines are cut where `geometry` says that they meet, and the areas are walked around from piece to piece. Everything
 * within {@link together} of each other is one, so that lines may touch, end on each other and lie on each other.
 *
 * What comes out is plain data for {@link openAreas}, so that another thread can do this.
 */
export function divideLines(lines: readonly DividingLine[], geometry: Pick<Geometry, 'crossings' | 'crossingsWith'>, gap: number): AreaMap {
  const sides = lines.flatMap(({ curves }, line) => curves.filter(goesAnywhere).map((curve) => sideOf(curve, line)));
  const cuts = cutsOf(sides, geometry);
  for (const bridge of gap > 0 ? bridgesOf(lines, sides, cuts, gap) : []) {
    addSide(bridge, sides, cuts, geometry);
  }

  const { edges, nodes } = piecesOf(sides, cuts);
  const leaving: Half[][] = nodes.map(() => []);
  edges.forEach(({ ends }, edge) => ends.forEach((node, way) => leaving[node]!.push(2 * edge + way)));
  const around = nodes.map((point, node) => sortedAround(point, leaving[node]!, edges));
  const walk = walker(edges, around);

  /** Every piece of a line is walked both ways, each with an area on its right. */
  const cycles: Cycle[] = [];
  const cycleOf = new Map<Half, number>();
  for (const first of around.flat()) {
    if (!cycleOf.has(first)) {
      const halves = walk(first);
      halves.forEach((half) => cycleOf.set(half, cycles.length));
      const points = halves.flatMap((half) => edges[half >> 1]!.points[half & 1]!);
      cycles.push({ halves, points, size: signedArea(points), box: boxAround(points) });
    }
  }

  // Around an area it goes one way and around all that hangs together the other, which then is a hole of the area it lies in.
  const areas = cycles.flatMap((cycle, index) => (cycle.size > leastArea ? [{ index, outer: cycle, holes: [] as Cycle[] }] : [])).sort((a, b) => a.outer.size - b.outer.size);
  const parts = partsOf(edges, nodes.length);
  const wholeOf = ({ halves }: Cycle) => parts[edges[halves[0]! >> 1]!.ends[0]]!;
  const areaOf = new Map(areas.map(({ index }, area) => [index, area]));
  cycles.forEach((cycle, index) => {
    if (cycle.size <= leastArea) {
      const area = areas.findIndex(({ outer }) => wholeOf(outer) !== wholeOf(cycle) && holds(outer, cycle.points[0]!));
      if (area >= 0) {
        areas[area]!.holes.push(cycle);
        areaOf.set(index, area);
      }
    }
  });
  return { curves: sides.map(({ curve }) => curve), edges, around, areas: areas.map(({ outer, holes }) => ({ outer, holes })), cycleOf, areaOf };
}

/** What {@link divideLines} finds: the pieces of the lines, how they hang together at their ends, and the areas between them. */
export type AreaMap = {
  curves: readonly Curve[];
  edges: readonly Edge[];
  around: readonly (readonly Half[])[];
  areas: readonly { outer: Cycle; holes: readonly Cycle[] }[];
  /** The cycle that each half edge is of, and the area that lies along a cycle. */
  cycleOf: ReadonlyMap<Half, number>;
  areaOf: ReadonlyMap<number, number>;
};

/** Answers questions about the areas of `map`. */
export function openAreas({ curves, edges, around, areas, cycleOf, areaOf }: AreaMap) {
  const walk = walker(edges, around);
  const insides: (Point | undefined)[] = [];

  return {
    /** How many areas there are; they are known by their number from 0 on. */
    count: areas.length,
    /** The area at `point`, if it is in one. */
    at(point: Point): number | undefined {
      const area = areas.findIndex(({ outer }) => holds(outer, point));
      return area < 0 ? undefined : area;
    },
    /** A point well inside of an area. */
    inside(area: number): Point {
      return (insides[area] ??= insideOf(areas[area]!));
    },
    /** The lines that some of the outline of an area lies on, by their number. */
    linesAround(area: number): Set<number> {
      const { outer, holes } = areas[area]!;
      return new Set([outer, ...holes].flatMap(({ halves }) => halves.flatMap((half) => edges[half >> 1]!.lines)));
    },
    /** The outline of some areas as one, clockwise where y points down and holes the other way. Its curves are whole parts of those of the lines. */
    outline(picked: ReadonlySet<number>): Contour[] {
      const taken = (half: Half) => {
        const area = areaOf.get(cycleOf.get(half)!);
        return area !== undefined && picked.has(area);
      };
      const boundary = new Set(around.flat().filter((half) => taken(half) && !taken(half ^ 1)));
      const found: Contour[] = [];
      for (const first of boundary) {
        if (boundary.has(first)) {
          const halves = walk(first, (half) => boundary.has(half));
          halves.forEach((half) => boundary.delete(half));
          found.push(contourOf(halves.map((half) => edges[half >> 1]!.runs[half & 1]!), curves));
        }
      }

      return found;
    }
  };
}

/** Finds the way on from a half edge with the same area on its right until it is back, over those that are `open`. */
function walker(edges: readonly Edge[], around: readonly (readonly Half[])[]) {
  const places = new Map(around.flatMap((halves) => halves.map((half, place) => [half, place] as const)));
  return (first: Half, open: (half: Half) => boolean = () => true): Half[] => {
    const way = [first];
    for (let half = first; ;) {
      const back = half ^ 1;
      const halves = around[edges[back >> 1]!.ends[back & 1]!]!;
      const place = places.get(back)!;
      // Turning from the way back, what comes first has the area on its right, too.
      const next = halves.map((_, turn) => halves[(place + 2 * halves.length - 1 - turn) % halves.length]!).find(open);
      if (next === undefined) {
        throw new Error('The outline of an area leads nowhere.');
      }

      half = next;
      if (half === first) {
        return way;
      }

      way.push(half);
    }
  };
}

export type DividedLines = ReturnType<typeof openAreas>;

/** A curve of a line, with points on its way; that of a bridge is of none of the lines, -1. */
type Side = { curve: Curve; line: number; box: Box; points: Point[] };
type Box = { left: number; top: number; right: number; bottom: number };
/** The part of a side from one place of it to another, which may lie before that. */
type Run = { side: number; from: number; to: number; curve: Curve };
/** A piece between two nodes, both ways round: its runs, the points it goes through up to but not with its end, and the lines that lie there. */
type Edge = { ends: [number, number]; runs: [Run, Run]; points: [Point[], Point[]]; lines: number[] };
/** An edge walked one way: twice its number, and one more for backwards. */
type Half = number;
type Cycle = { halves: Half[]; points: Point[]; size: number; box: Box };

/** What is nearer to each other than this many pixels is in one place: far less than shows and more than two calculations differ by. */
const together = 0.02;
/** The area under which there is nothing to fill, in square pixels. */
const leastArea = 0.01;

/** Where a side is cut, and the side that it meets there, which may be itself. */
type Cut = { at: number; by: number };

/** Where each of `sides` is cut: where it meets others, and where one ends on it or a rounding short of it. */
function cutsOf(sides: readonly Side[], { crossings }: Pick<Geometry, 'crossings'>): Cut[][] {
  const cuts: Cut[][] = sides.map(() => []);
  for (const { one, at, other, there } of crossings(sides.map(({ curve }) => curve))) {
    cuts[one]!.push({ at, by: other });
    cuts[other]!.push({ at: there, by: one });
  }

  const ends = createGrid<{ point: Point; by: number }>(endCell);
  sides.forEach(({ curve: [start, , , end] }, by) => [start, end].forEach((point) => ends.add(point, { point, by })));
  sides.forEach((side, index) => {
    for (const { point, by } of ends.within(side.box, together)) {
      if (by !== index) {
        cutAt(side, point, by, cuts[index]!);
      }
    }
  });
  return cuts;
}

/** Puts `side` to `sides`, whose `cuts` are known, and cuts it and them where they meet. */
function addSide(side: Side, sides: Side[], cuts: Cut[][], { crossingsWith }: Pick<Geometry, 'crossingsWith'>) {
  const own: Cut[] = [];
  const near = sides.flatMap((other, index) => (apart(side.box, other.box) ? [] : [index]));
  for (const { at, other, there } of crossingsWith(side.curve, near.map((index) => sides[index]!.curve))) {
    own.push({ at, by: near[other]! });
    cuts[near[other]!]!.push({ at: there, by: sides.length });
  }

  for (const index of near) {
    const { curve: [start, , , end] } = sides[index]!;
    [start, end].forEach((point) => cutAt(side, point, index, own));
    [side.curve[0], side.curve[3]].forEach((point) => cutAt(sides[index]!, point, sides.length, cuts[index]!));
  }

  sides.push(side);
  cuts.push(own);
}

/** Cuts `side` at `point`, an end of the side `by`, if it goes through there. */
function cutAt(side: Side, point: Point, by: number, cuts: Cut[]) {
  if (comesNear(side, point)) {
    const { t, distance } = nearestOnCurve(side.curve, point);
    if (distance < together) {
      cuts.push({ at: t, by });
    }
  }
}

/** Whether the straight sides that stand for a curve come so near to `point` that the curve may go through it. */
function comesNear({ points, box, curve }: Side, point: Point): boolean {
  const reach = precision + together;
  return holdsBox(box, point, together) && points.some((from, index) => {
    const to = points[index + 1] ?? curve[3];
    const [x, y] = [to.x - from.x, to.y - from.y];
    const share = Math.max(0, Math.min(1, ((point.x - from.x) * x + (point.y - from.y) * y) / (x * x + y * y || 1)));
    return Math.hypot(from.x + x * share - point.x, from.y + y * share - point.y) < reach;
  });
}

function sideOf(curve: Curve, line: number): Side {
  return { curve, line, box: boxAround(curve), points: pointsOf(curve) };
}

function apart(a: Box, b: Box): boolean {
  return a.left > b.right + together || b.left > a.right + together || a.top > b.bottom + together || b.top > a.bottom + together;
}

/** Straight lines from the open ends of `lines` to what is nearest within `gap`: another open end, or else a line. */
function bridgesOf(lines: readonly DividingLine[], sides: readonly Side[], cuts: readonly Cut[][], gap: number): Side[] {
  const own = lines.map(() => [] as number[]);
  sides.forEach(({ line }, side) => own[line]!.push(side));
  const loose = lines.flatMap(({ closed }, line) => {
    const way = own[line]!;
    return closed || !way.length
      ? []
      : [{ line, point: sides[way[0]!]!.curve[0], way }, { line, point: sides[way.at(-1)!]!.curve[3], way: way.toReversed() }].filter(isLoose);
  });
  return loose.flatMap((end): Side[] => {
    const { line, point } = end;
    const nearest = (all: Point[]) => all.map((to) => ({ to, distance: away(to, point) })).filter(({ distance }) => distance > together && distance <= gap)
      .sort((a, b) => a.distance - b.distance)[0]?.to;
    const to = nearest(loose.flatMap((other) => (other === end ? [] : [other.point]))) ??
      nearest(sides.flatMap((side) => (side.line !== line && holdsBox(side.box, point, gap) ? [nearestOnCurve(side.curve, point).point] : [])));
    const curve: Curve | undefined = to && [point, point, to, to];
    return curve ? [sideOf(curve, -1)] : [];
  });

  /** Whether the line from `point` on, its end, meets nothing as far as `gap` along it. Otherwise that is a tail that hangs over. */
  function isLoose({ point, way }: { point: Point; way: readonly number[] }): boolean {
    let passed = 0;
    let from = point;
    for (const [index, side] of way.entries()) {
      const { curve } = sides[side]!;
      const to = away(from, curve[0]) < away(from, curve[3]) ? curve[3] : curve[0];
      for (const { at, by } of cuts[side]!) {
        const met = curvePoint(curve, at);
        const [before, after] = splitCurve(curve, at);
        // The sides of a line meet where one follows the other.
        const follows = (by === way[index - 1] && away(met, from) < together) || (by === way[index + 1] && away(met, to) < together);
        if (!follows && passed + lengthOf(to === curve[3] ? before : after) <= gap) {
          return false;
        }
      }

      passed += lengthOf(curve);
      from = to;
      if (passed > gap) {
        break;
      }
    }

    return true;
  }
}

/** The pieces of `sides` between their `cuts`, one where several lie on each other, without those that lead nowhere. */
function piecesOf(sides: readonly Side[], cuts: readonly Cut[][]): { edges: Edge[]; nodes: Point[] } {
  const nodes: Point[] = [];
  const known = createGrid<number>(2 * together);
  const nodeAt = (point: Point) => {
    const near = known.within({ left: point.x, top: point.y, right: point.x, bottom: point.y }, together).find((node) => away(nodes[node]!, point) < together);
    if (near !== undefined) {
      return near;
    }

    known.add(point, nodes.length);
    return nodes.push(point) - 1;
  };
  // Ends of the lines come first, so that a crossing beside one is there and not the other way round.
  sides.forEach(({ curve }) => [curve[0], curve[3]].forEach(nodeAt));

  const between = new Map<string, Edge[]>();
  sides.forEach(({ curve, line }, side) => {
    const sorted = [0, ...cuts[side]!.map(({ at }) => at).sort((a, b) => a - b), 1];
    let from = 0;
    for (const to of sorted.slice(1)) {
      const [start, end] = [from, to].map((at) => nodeAt(curvePoint(curve, at))) as [number, number];
      const middle = curvePoint(curve, (from + to) / 2);
      if (start === end && away(middle, nodes[start]!) < 2 * together) {
        // The way back to the start of a round line ends at 1 all the same.
        continue;
      }

      const run = { side, from, to, curve: partOf(curve, from, to, nodes[start]!, nodes[end]!) };
      from = to;
      const key = start < end ? `${start} ${end}` : `${end} ${start}`;
      const others = between.get(key) ?? [];
      between.set(key, others);
      const same = others.find((other) => lieTogether(other.runs[0].curve, run.curve));
      if (same) {
        same.lines.push(line);
        continue;
      }

      const [ahead, back] = [run, { side, from: to, to: run.from, curve: turned(run.curve) }];
      others.push({ ends: [start, end], runs: [ahead, back], points: [pointsOf(ahead.curve), pointsOf(back.curve)], lines: line < 0 ? [] : [line] });
    }
  });

  const edges = [...between.values()].flat();
  const degrees = nodes.map(() => 0);
  const at = nodes.map(() => [] as Edge[]);
  edges.forEach((edge) => edge.ends.forEach((node) => {
    degrees[node]!++;
    at[node]!.push(edge);
  }));
  const gone = new Set<Edge>();
  const loose = degrees.flatMap((degree, node) => (degree === 1 ? [node] : []));
  for (let node = loose.pop(); node !== undefined; node = loose.pop()) {
    const edge = at[node]!.find((edge) => !gone.has(edge));
    if (edge && degrees[node] === 1) {
      gone.add(edge);
      for (const end of edge.ends) {
        degrees[end]!--;
        if (degrees[end] === 1) {
          loose.push(end);
        }
      }
    }
  }

  return { edges: edges.filter((edge) => !gone.has(edge)), nodes };
}

/**
 * `halves`, which all leave `point`, clockwise where y points down. Lines may leave it the same way and part later, so
 * they are sorted by where they first come through a circle around it that none of them ends in.
 */
function sortedAround(point: Point, halves: readonly Half[], edges: readonly Edge[]): Half[] {
  // Two are in order either way.
  if (halves.length < 3) {
    return [...halves];
  }

  const curves = halves.map((half) => edges[half >> 1]!.runs[half & 1]!.curve);
  const ways = curves.map((curve) => {
    const next = curve.slice(1).find((other) => away(other, point) > together) ?? curve[3];
    return Math.atan2(next.y - point.y, next.x - point.x);
  });
  const order = ways.map((_, index) => index).sort((a, b) => ways[a]! - ways[b]!);
  if (order.every((index, place) => (ways[order[(place + 1) % order.length]!]! - ways[index]! + (place === order.length - 1 ? 2 * Math.PI : 0)) > clearTurn)) {
    return order.map((index) => halves[index]!);
  }

  const radius = Math.min(...curves.map((curve) => Math.max(...steps(exitSteps).map((t) => away(curvePoint(curve, t), point))))) / 2;
  const angles = new Map(halves.map((half, index) => {
    const curve = curves[index]!;
    const out = steps(exitSteps).find((t) => away(curvePoint(curve, t), point) >= radius)!;
    let [low, high] = [out - 1 / exitSteps, out];
    for (let round = 0; round < 40; round++) {
      const middle = (low + high) / 2;
      if (away(curvePoint(curve, middle), point) >= radius) {
        high = middle;
      } else {
        low = middle;
      }
    }

    const at = curvePoint(curve, high);
    return [half, Math.atan2(at.y - point.y, at.x - point.x)];
  }));
  return halves.toSorted((a, b) => angles.get(a)! - angles.get(b)!);
}

/** Which nodes hang together, as a number for each. */
function partsOf(edges: readonly Edge[], count: number): number[] {
  const parents = Array.from({ length: count }, (_, node) => node);
  const root = (node: number): number => {
    let at = node;
    while (parents[at] !== at) {
      parents[at] = parents[parents[at]!]!;
      at = parents[at]!;
    }

    return at;
  };
  edges.forEach(({ ends: [a, b] }) => {
    parents[root(a)] = root(b);
  });
  return parents.map((_, node) => root(node));
}

/** The closed line through `runs`, at least two: those that go on along one curve as one, and straight ones that do so in one line. */
function contourOf(runs: readonly Run[], curves: readonly Curve[]): Contour {
  const whole: Run[] = [];
  const straight = (before: Run, run: Run) => isStraightCurve(before.curve) && isStraightCurve(run.curve) && goesOn(before.curve[0], run.curve[0], run.curve[3]);
  const joins = (before: Run, run: Run) => straight(before, run) ||
    (before.side === run.side && before.to === run.from && before.to !== before.from && (before.to > before.from) === (run.to > run.from));
  const joined = (before: Run, run: Run): Run => {
    const [start, end] = [before.curve[0], run.curve[3]];
    return { side: run.side, from: before.from, to: run.to, curve: straight(before, run) ? [start, start, end, end] : partOf(curves[run.side]!, before.from, run.to, start, end) };
  };
  for (const run of runs) {
    const before = whole.at(-1);
    if (before && joins(before, run)) {
      whole[whole.length - 1] = joined(before, run);
    } else {
      whole.push(run);
    }
  }

  // The walk may begin in the middle of a curve.
  while (whole.length > 2 && joins(whole.at(-1)!, whole[0]!)) {
    whole[0] = joined(whole.pop()!, whole[0]!);
  }

  const found = whole.length === 1 ? splitCurve(whole[0]!.curve, 0.5) : whole.map(({ curve }) => curve);
  return { start: found[0]![0], curves: found.map(([, out, into, end]) => [out, into, end]) };
}

/** Whether the way from `before` over `at` to `after` is one straight line. */
function goesOn(before: Point, at: Point, after: Point): boolean {
  const [x, y] = [after.x - before.x, after.y - before.y];
  const length = Math.hypot(x, y);
  return (at.x - before.x) * x + (at.y - before.y) * y > 0 && (after.x - at.x) * x + (after.y - at.y) * y > 0 &&
    Math.abs((at.x - before.x) * y - (at.y - before.y) * x) < 1e-6 * length * Math.max(1, length);
}

/** The part of `curve` between two places, or backwards, with its ends put at `start` and `end`. */
function partOf(curve: Curve, from: number, to: number, start: Point, end: Point): Curve {
  if (isStraightCurve(curve)) {
    return [start, start, end, end];
  }

  if (from > to) {
    return turned(partOf(curve, to, from, end, start));
  }

  const shorter = to < 1 ? splitCurve(curve, to)[0] : curve;
  const [a, out, into, b] = from > 0 ? splitCurve(shorter, from / to)[1] : shorter;
  return [start, { x: out.x + start.x - a.x, y: out.y + start.y - a.y }, { x: into.x + end.x - b.x, y: into.y + end.y - b.y }, end];
}

function turned([start, out, into, end]: Curve): Curve {
  return [end, into, out, start];
}

/** Whether two curves with the same ends run along each other. */
function lieTogether(a: Curve, b: Curve): boolean {
  return [0.25, 0.5, 0.75].every((t) => nearestOnCurve(a, curvePoint(b, t)).distance < together && nearestOnCurve(b, curvePoint(a, t)).distance < together);
}

/** The points a curve goes through, without its end. */
function pointsOf(curve: Curve): Point[] {
  if (isStraightCurve(curve)) {
    return [curve[0]];
  }

  // Between two points of a cubic curve a step apart it strays from the line through them by its second difference at most.
  const [from, out, into, to] = curve;
  const bend = Math.max(Math.hypot(from.x - 2 * out.x + into.x, from.y - 2 * out.y + into.y), Math.hypot(out.x - 2 * into.x + to.x, out.y - 2 * into.y + to.y));
  const count = Math.max(2, Math.ceil(Math.sqrt((0.75 * bend) / precision)));
  return Array.from({ length: count }, (_, step) => curvePoint(curve, step / count));
}

/** A point of an area far from its outline: in the middle of the widest way across it, at one of several heights. */
function insideOf({ outer, holes }: { outer: Cycle; holes: readonly Cycle[] }): Point {
  const { top, bottom } = outer.box;
  let best: { point: Point; width: number } | undefined;
  for (let step = 1; step < 16; step++) {
    // Not at even shares, where corners often are.
    const y = top + ((bottom - top) * (step + 0.137)) / 16.3;
    const met = [outer, ...holes].flatMap(({ points }) => points.flatMap((a, index) => {
      const b = points[(index + 1) % points.length]!;
      return a.y > y !== b.y > y ? [a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y)] : [];
    })).sort((a, b) => a - b);
    for (let index = 0; index + 1 < met.length; index += 2) {
      const [from, to] = [met[index]!, met[index + 1]!];
      if (!best || to - from > best.width) {
        best = { point: { x: (from + to) / 2, y }, width: to - from };
      }
    }
  }

  return best?.point ?? outer.points[0]!;
}

function holds({ points, box }: Cycle, point: Point): boolean {
  if (!holdsBox(box, point, 0)) {
    return false;
  }

  let inside = false;
  points.forEach((a, index) => {
    const b = points[(index + 1) % points.length]!;
    if (a.y > point.y !== b.y > point.y && point.x < a.x + ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y)) {
      inside = !inside;
    }
  });
  return inside;
}

function holdsBox({ left, top, right, bottom }: Box, { x, y }: Point, reach: number): boolean {
  return x >= left - reach && x <= right + reach && y >= top - reach && y <= bottom + reach;
}

function signedArea(points: readonly Point[]): number {
  return points.reduce((sum, a, index) => {
    const b = points[(index + 1) % points.length]!;
    return sum + a.x * b.y - b.x * a.y;
  }, 0) / 2;
}

/** The box around `points`; a curve does not leave that of its control points. */
function boxAround(points: readonly Point[]): Box {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { x, y } of points) {
    box.left = Math.min(box.left, x);
    box.top = Math.min(box.top, y);
    box.right = Math.max(box.right, x);
    box.bottom = Math.max(box.bottom, y);
  }

  return box;
}

function goesAnywhere(curve: Curve): boolean {
  const { left, top, right, bottom } = boxAround(curve);
  return Math.max(right - left, bottom - top) > 1e-9;
}

function lengthOf(curve: Curve): number {
  const points = [...pointsOf(curve), curve[3]];
  return points.slice(1).reduce((sum, point, index) => sum + away(point, points[index]!), 0);
}

function away(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function steps(count: number): number[] {
  return Array.from({ length: count }, (_, step) => (step + 1) / count);
}

/** Things at points, to be found by where they are; `cell` is how large a square is that is looked through at once. */
function createGrid<Value>(cell: number) {
  const cells = new Map<number, { point: Point; value: Value }[]>();
  const place = (length: number) => Math.floor(length / cell);
  // Squares that share a number only have more to look through.
  const keyOf = (x: number, y: number) => (Math.imul(x, 73_856_093) ^ Math.imul(y, 19_349_663)) | 0;
  return {
    add(point: Point, value: Value) {
      const key = keyOf(place(point.x), place(point.y));
      const there = cells.get(key);
      if (there) {
        there.push({ point, value });
      } else {
        cells.set(key, [{ point, value }]);
      }
    },
    /** What lies in `box` or up to `reach` beside it. */
    within(box: Box, reach: number): Value[] {
      const [left, right] = [place(box.left - reach), place(box.right + reach)];
      const [top, bottom] = [place(box.top - reach), place(box.bottom + reach)];
      // A large box may have more squares than there are things.
      const keys = new Set<number>();
      if ((right - left + 1) * (bottom - top + 1) > cells.size) {
        [...cells.keys()].forEach((key) => keys.add(key));
      } else {
        for (let x = left; x <= right; x++) {
          for (let y = top; y <= bottom; y++) {
            keys.add(keyOf(x, y));
          }
        }
      }

      const found: Value[] = [];
      for (const key of keys) {
        for (const { point, value } of cells.get(key) ?? []) {
          if (holdsBox(box, point, reach)) {
            found.push(value);
          }
        }
      }

      return found;
    }
  };
}

/** The size of the squares that ends of lines are looked for in, in pixels. */
const endCell = 32;
/** How far the straight sides that stand for a curve may lie from it where only what lies in an area matters, in pixels. */
const precision = 0.1;
/** The angle between two lines, in radians, that their directions alone tell apart: far more than rounding turns one by. */
const clearTurn = 0.01;
/** In how many steps the way of a curve out of a circle is looked for. */
const exitSteps = 32;
