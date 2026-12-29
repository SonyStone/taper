import { cornerArc } from '@taperpaint/core/vectorCorners';
import type { VectorNode } from '@taperpaint/core/vectorShapes';
import type { Geometry } from '@taperpaint/geometry';
import { curveCount, curveOf, leftWidths, withHandle, type PathLine } from './pathEdit';

/**
 * `line` with as few of its points as let it go no farther than `tolerance` from where it went. Those that stay keep
 * their places, and so do corners, rounded or not, and the widths of the line. With `stretch`, two points of the line,
 * only what lies between them changes, over the first point where that is where it leads.
 */
export function cleanLine({ thin }: Geometry, line: PathLine, tolerance: number, stretch?: Stretch): PathLine {
  const count = curveCount(line);
  if (count < 2) {
    return line;
  }

  const inside = (index: number) => !stretch || (stretch.from < stretch.to ? index > stretch.from && index < stretch.to : index > stretch.from || index < stretch.to);
  const curves = Array.from({ length: count }, (_, index) => {
    const [, ...rest] = curveOf(line, index);
    return rest as [typeof rest[0], typeof rest[1], typeof rest[2]];
  });
  const stays = thin({ start: line.nodes[0]!, curves }, line.closed, line.nodes.map(({ corner }, index) => !!corner || !inside(index)), tolerance);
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

/** The part of a line from one point on to another, which on a closed line may lead over its first point. */
export type Stretch = { from: number; to: number };

/** The shortest stretch of `line` with all of the points `picked` in it; undefined for the whole line, as for a single point. */
export function stretchOf({ closed, nodes }: PathLine, picked: readonly number[]): Stretch | undefined {
  const order = [...new Set(picked)].sort((a, b) => a - b);
  if (order.length < 2 || order.length === nodes.length) {
    return undefined;
  }

  if (!closed) {
    return { from: order[0]!, to: order.at(-1)! };
  }

  // It leaves out the longest way between two of them that follow each other.
  const gaps = order.map((from, place) => ({ from, to: order[(place + 1) % order.length]!, length: ((order[place + 1] ?? order[0]! + nodes.length) - from) }));
  const { from, to } = gaps.reduce((longest, gap) => (gap.length > longest.length ? gap : longest));
  return { from: to, to: from };
}

/**
 * How far a line of `size`, its longer side in pixels of the drawing, may go beside where it went for a `strength` from
 * 0 to 100. It begins with less than shows at full size, and ends where the shape is only told from afar.
 */
export function toleranceOf(strength: number, size: number): number {
  const [least, most] = [Math.min(0.1, size / 2000), size / 50];
  return least * (most / least) ** (strength / 100);
}
