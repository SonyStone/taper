import type { Point } from '@taperpaint/core/camera';
import type { VectorNode } from '@taperpaint/core/vectorShapes';

/** One line of a path. */
export type SvgLine = { closed: boolean; nodes: VectorNode[] };

/** The lines that SVG path data draws, their curves made cubic. Throws for data that is no path, unless `asFar` as it is one will do. */
export function readPathData(data: string, asFar = false): SvgLine[] {
  const lines: SvgLine[] = [];
  let at: Point = { x: 0, y: 0 };
  let start = at;
  let line: SvgLine | undefined;
  /** What pulled the curve before, which a smooth command mirrors if that was of its kind. */
  let pulled: { kind: 'C' | 'Q'; point: Point } | undefined;

  const from = () => {
    if (!line) {
      line = { closed: false, nodes: [{ ...at }] };
      lines.push(line);
    }

    return line.nodes;
  };
  const curveTo = (out: Point | undefined, into: Point | undefined, to: Point) => {
    const nodes = from();
    const last = nodes.at(-1)!;
    nodes[nodes.length - 1] = { ...last, ...(out && !same(out, last) && { out }) };
    nodes.push({ ...to, ...(into && !same(into, to) && { in: into }) });
    at = to;
  };
  const mirrored = (kind: 'C' | 'Q'): Point =>
    pulled?.kind === kind ? { x: 2 * at.x - pulled.point.x, y: 2 * at.y - pulled.point.y } : at;
  const quadratic = (pull: Point, to: Point) => {
    const toward = (end: Point) => ({ x: end.x + ((pull.x - end.x) * 2) / 3, y: end.y + ((pull.y - end.y) * 2) / 3 });
    curveTo(toward(at), toward(to), to);
    pulled = { kind: 'Q', point: pull };
  };

  for (const { name, values } of asFar ? soundOnes(data) : commandsOf(data)) {
    const relative = name === name.toLowerCase();
    const number = (index: number) => values[index]!;
    const point = (index: number): Point => ({ x: number(index) + (relative ? at.x : 0), y: number(index + 1) + (relative ? at.y : 0) });
    const before = pulled;
    pulled = undefined;
    switch (name.toUpperCase()) {
      case 'M':
        at = point(0);
        start = at;
        line = undefined;
        break;
      case 'L':
        curveTo(undefined, undefined, point(0));
        break;
      case 'H':
        curveTo(undefined, undefined, { x: number(0) + (relative ? at.x : 0), y: at.y });
        break;
      case 'V':
        curveTo(undefined, undefined, { x: at.x, y: number(0) + (relative ? at.y : 0) });
        break;
      case 'C': {
        const [out, into, to] = [point(0), point(2), point(4)];
        curveTo(out, into, to);
        pulled = { kind: 'C', point: into };
        break;
      }
      case 'S': {
        pulled = before;
        const [out, into, to] = [mirrored('C'), point(0), point(2)];
        curveTo(out, into, to);
        pulled = { kind: 'C', point: into };
        break;
      }
      case 'Q':
        quadratic(point(0), point(2));
        break;
      case 'T':
        pulled = before;
        quadratic(mirrored('Q'), point(0));
        break;
      case 'A': {
        const to = point(5);
        const curves = arcCurves(at, to, { rx: number(0), ry: number(1), turn: number(2), large: !!number(3), clockwise: !!number(4) });
        if (curves) {
          curves.forEach(([out, into, end]) => curveTo(out, into, end));
        } else {
          curveTo(undefined, undefined, to);
        }

        break;
      }
      case 'Z':
        if (line) {
          closeLine(line);
        }

        // What follows without a move goes on from the start of the closed line.
        at = start;
        line = undefined;
    }
  }

  return lines;
}

/** The commands of path data up to the first that is broken, which browsers draw. */
function* soundOnes(data: string): Iterable<{ name: string; values: number[] }> {
  try {
    yield* commandsOf(data);
  } catch {
    // The rest is not shown.
  }
}

/** The commands of path data, each with its name and its numbers. One that goes on without a name has that of the one before. */
function* commandsOf(data: string): Iterable<{ name: string; values: number[] }> {
  let index = 0;
  const take = (pattern: RegExp) => {
    pattern.lastIndex = index;
    const [found] = pattern.exec(data) ?? [];
    index += found?.length ?? 0;
    return found;
  };
  let name: string | undefined;
  while (take(/\s*,?\s*/y) !== undefined && index < data.length) {
    // More points after a move are lines, and nothing goes on from a closed line without a name.
    name = take(/[mlhvcsqtaz]/iy) ?? name?.replace('m', 'l').replace('M', 'L').replace(/z/i, '');
    if (!name) {
      throw new Error(`Path data has something else than a command at ${index}.`);
    }

    const count = counts[name.toLowerCase() as keyof typeof counts];
    const values = Array.from({ length: count }, (_, value) => {
      take(/\s*,?\s*/y);
      // The two flags of an arc may be written without a space after them.
      const found = take(count === 7 && (value === 3 || value === 4) ? /[01]/y : /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/iy);
      if (found === undefined || !Number.isFinite(Number(found))) {
        throw new Error(`Path data has no number at ${index}.`);
      }

      return Number(found);
    });
    yield { name, values };
  }
}

/** How many numbers each command takes. */
const counts = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

/**
 * An arc of an ellipse that is turned by `turn` degrees, as curves of a quarter at most; an ellipse too small to reach
 * both ends grows. There are none back to where it starts. Undefined for one without a width, which is a straight line. After the notes on arcs of SVG 2.
 */
function arcCurves(
  from: Point, to: Point, { rx, ry, turn, large, clockwise }: { rx: number; ry: number; turn: number; large: boolean; clockwise: boolean }
): [Point, Point, Point][] | undefined {
  if (same(from, to)) {
    return [];
  }

  if (!rx || !ry) {
    return undefined;
  }

  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  // Half of the way between the ends, where the ellipse is a circle of radius 1.
  const [dx, dy] = [(from.x - to.x) / 2, (from.y - to.y) / 2];
  const half = { x: (cos * dx + sin * dy) / Math.abs(rx), y: (cos * dy - sin * dx) / Math.abs(ry) };
  const reach = Math.hypot(half.x, half.y);
  const grown = Math.max(1, reach);
  const off = (large === clockwise ? -1 : 1) * Math.sqrt(Math.max(0, grown * grown - reach * reach)) / reach;
  const center = { x: off * half.y, y: -off * half.x };
  const start = Math.atan2(half.y - center.y, half.x - center.x);
  const between = Math.atan2(-half.y - center.y, -half.x - center.x) - start;
  const sweep = clockwise ? (between < 0 ? between + 2 * Math.PI : between) : between > 0 ? between - 2 * Math.PI : between;
  const place = (x: number, y: number): Point => {
    const [a, b] = [(center.x + x) * Math.abs(rx), (center.y + y) * Math.abs(ry)];
    return { x: (from.x + to.x) / 2 + cos * a - sin * b, y: (from.y + to.y) / 2 + sin * a + cos * b };
  };
  const count = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const pull = (4 / 3) * Math.tan(sweep / count / 4) * grown;
  return Array.from({ length: count }, (_, index) => {
    const [a, b] = [index, index + 1].map((step) => start + (sweep * step) / count) as [number, number];
    const [p, q] = [a, b].map((angle) => ({ x: Math.cos(angle) * grown, y: Math.sin(angle) * grown })) as [Point, Point];
    return [
      place(p.x - Math.sin(a) * pull, p.y + Math.cos(a) * pull), place(q.x + Math.sin(b) * pull, q.y - Math.cos(b) * pull),
      index === count - 1 ? to : place(q.x, q.y)
    ];
  });
}

/** Leads `line` back to its first point; a last point on top of that is the same one. */
function closeLine(line: SvgLine) {
  const { nodes } = line;
  line.closed = true;
  if (nodes.length > 1 && same(nodes[0]!, nodes.at(-1)!)) {
    const { in: into } = nodes.pop()!;
    nodes[0] = { ...nodes[0]!, ...(into && { in: into }) };
  }
}

function same(a: Point, b: Point) {
  return Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
}
