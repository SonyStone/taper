import type { Point } from '@taperpaint/core/camera';
import type { VectorNode } from '@taperpaint/core/vectorShapes';

/** One line of a path. */
export type SvgLine = { closed: boolean; nodes: VectorNode[] };

/** The lines that SVG path data draws, their curves made cubic. Throws for data that is no path. */
export async function readPathData(data: string): Promise<SvgLine[]> {
  const { arcSegmentToCubics, commandsFromPathData } = await import('path-bool');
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

  for (const [name, ...given] of commandsFromPathData(data)) {
    const relative = name === name.toLowerCase();
    // Absolute points come as pairs and relative ones as single numbers.
    const values = given.flat() as (number | boolean)[];
    const number = (index: number) => values[index] as number;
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
        const parts = arcSegmentToCubics([
          'A', [at.x, at.y], number(0), number(1), number(2), values[3] as boolean, values[4] as boolean, [to.x, to.y]
        ]);
        parts.forEach((part, index) => {
          const end = index === parts.length - 1 ? to : pointOf(part.at(-1) as readonly number[]);
          if (part[0] === 'C') {
            curveTo(pointOf(part[2]), pointOf(part[3]), end);
          } else {
            curveTo(undefined, undefined, end);
          }
        });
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

/** Leads `line` back to its first point; a last point on top of that is the same one. */
function closeLine(line: SvgLine) {
  const { nodes } = line;
  line.closed = true;
  if (nodes.length > 1 && same(nodes[0]!, nodes.at(-1)!)) {
    const { in: into } = nodes.pop()!;
    nodes[0] = { ...nodes[0]!, ...(into && { in: into }) };
  }
}

function pointOf(pair: readonly number[]): Point {
  return { x: pair[0]!, y: pair[1]! };
}

function same(a: Point, b: Point) {
  return Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
}
