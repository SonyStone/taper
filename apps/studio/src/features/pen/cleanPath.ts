import type { Point } from '@taperpaint/core/camera';
import { cornerArc } from '@taperpaint/core/vectorCorners';
import type { VectorNode } from '@taperpaint/core/vectorShapes';
import type { Geometry } from '@taperpaint/geometry';
import { curveCount, curveOf, leftWidths, withHandle, type PathLine } from './pathEdit';

/**
 * `line` with as few of its points as let it go no farther than `tolerance` from where it went. Those that stay keep
 * their places, and so do corners, rounded or not, and the widths of the line. Only points of `loose` go.
 */
export function cleanLine({ thin }: Geometry, line: PathLine, tolerance: number, loose: ReadonlySet<number>): PathLine {
  const count = curveCount(line);
  if (count < 2 || !loose.size) {
    return line;
  }

  const curves = Array.from({ length: count }, (_, index) => {
    const [, ...rest] = curveOf(line, index);
    return rest as [typeof rest[0], typeof rest[1], typeof rest[2]];
  });
  const stays = thin({ start: line.nodes[0]!, curves }, line.closed, line.nodes.map(({ corner }, index) => !!corner || !loose.has(index)), tolerance);
  if (stays.length === line.nodes.length) {
    return line;
  }

  const nodes = stays.map(({ index, soft, leads }, place): VectorNode => {
    const before = stays[place - 1]?.leads ?? (line.closed ? stays.at(-1)!.leads : 'same');
    let node = line.nodes[index]!;
    if (before !== 'same') {
      node = withHandle(node, 'in', before === 'straight' ? undefined : before[1]);
    }

    if (leads !== 'same') {
      node = withHandle(node, 'out', leads === 'straight' ? undefined : leads[0]);
    }

    // With more room around it a corner would become as large as it was asked to be, and not only as there was room for.
    const round = node.corner && cornerArc(line, index);
    return {
      ...node, ...(soft && !node.corner && typeof before === 'object' && typeof leads === 'object' && { smooth: true }),
      ...(round && round.radius < node.corner!.radius && { corner: { ...node.corner!, radius: round.radius } })
    };
  });
  return { closed: line.closed, nodes, ...(line.widths && { widths: leftWidths(line, stays.map(({ index }) => index)) }) };
}

/** The points between those `picked` of `line`, on the shortest way over all of them, or all points for a single one. */
export function pointsBetween({ closed, nodes }: PathLine, picked: readonly number[]): Set<number> {
  const all = nodes.map((_, index) => index);
  const order = [...new Set(picked)].sort((a, b) => a - b);
  const [first, last] = [order[0]!, order.at(-1)!];
  if (order.length < 2 || order.length === nodes.length) {
    return new Set(order.length ? all : []);
  }

  if (!closed) {
    return new Set(all.slice(first + 1, last));
  }

  // The way leaves out the longest one between two of them that follow each other.
  const gaps = order.map((from, place) => ({ from, to: order[place + 1] ?? first + nodes.length }));
  const { from, to } = gaps.reduce((longest, gap) => (gap.to - gap.from > longest.to - longest.from ? gap : longest));
  return new Set(all.filter((index) => ![index, index + nodes.length].some((place) => place >= from && place <= to)));
}

/** The points of `line` within `reach` of the way from one place to another. */
export function pointsAlong({ nodes }: PathLine, from: Point, to: Point, reach: number): number[] {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const square = dx * dx + dy * dy || 1;
  return nodes.flatMap(({ x, y }, index) => {
    const share = Math.max(0, Math.min(1, ((x - from.x) * dx + (y - from.y) * dy) / square));
    return Math.hypot(from.x + dx * share - x, from.y + dy * share - y) <= reach ? [index] : [];
  });
}

/**
 * How far the lines of a shape of `size`, its longer side in pixels of the drawing, may go beside where they went for a `strength` from
 * 0 to 100. It begins with less than shows at full size, and ends where the shape is only told from afar.
 */
export function toleranceOf(strength: number, size: number): number {
  const [least, most] = [Math.min(0.1, size / 2000), size / 50];
  return least * (most / least) ** (strength / 100);
}
