import { agreed, fromOrigin, maxSpan, partsBounds, type Panel, type Part, type Span, type StretchResolver } from './board';

/** Whether a part may be stretched along `axis` as its panel is; see `partGrows`. */
export type Grows = (part: Part, axis: keyof Span) => boolean;

/** The parts that stretch as `stretch` tells. */
export const growing =
  (stretch: StretchResolver): Grows =>
  (part, axis) =>
    stretch(part)?.[axis] ?? false;

/**
 * `parts` of a panel after it is made `by` cells larger, or smaller where negative; they need not be whole. The parts that
 * can stretch do: in every line of cells the longest of them takes the change, and what lies after it moves along. Buttons
 * keep their size, and a line of nothing but buttons stays as it is. A part stretches down to `least` cells, two without it,
 * and up to `most`, so the panel may end up less changed than asked; `partsBounds` tells its size.
 */
export function resizeParts(parts: readonly Part[], by: Span, grows: Grows, least: Limit = () => smallest, most: Limit = () => Infinity): Part[] {
  return stretch(stretch(parts, 'columns', by.columns, grows, least, most), 'rows', by.rows, grows, least, most);
}

/** The fewest cells a part that stretches along `axis` is left with, or the most it takes. */
export type Limit = (part: Part, axis: keyof Span) => number;

function stretch(parts: readonly Part[], axis: keyof Span, by: number, grows: Grows, least: Limit, most: Limit): Part[] {
  if (by === 0) {
    return [...parts];
  }

  const along = axis === 'columns' ? 'column' : 'row';
  const [across, breadth] = axis === 'columns' ? (['row', 'rows'] as const) : (['column', 'columns'] as const);
  const inLine = (a: Part, b: Part) =>
    a.cell[across] < b.cell[across] + b.span[breadth] - rounding && b.cell[across] < a.cell[across] + a.span[breadth] - rounding;
  const longest = (part: Part) =>
    grows(part, axis) &&
    parts.every((other) => other === part || !inLine(part, other) || !grows(other, axis) || other.span[axis] <= part.span[axis]);
  const moved = pushed(parts, { start: ({ cell }) => cell[along], length: ({ span }) => span[axis], inLine }, (part, shift) => {
    const wanted = longest(part) ? by - shift : 0;
    return by > 0
      ? Math.max(0, Math.min(wanted, most(part, axis) - part.span[axis]))
      : Math.max(Math.min(0, wanted), Math.min(0, least(part, axis) - part.span[axis]));
  });

  return parts.map((part) => {
    const { shift, growth } = moved.get(part)!;
    return shift === 0 && growth === 0
      ? part
      : {
          ...part,
          cell: { ...part.cell, [along]: part.cell[along] + shift },
          span: { ...part.span, [axis]: part.span[axis] + growth }
        };
  });
}

/** The cells floating `panel` has, which need not be whole where it was stretched. */
export function shownSize({ parts, size }: Panel, grows: Grows): Span {
  return partsBounds(shownParts(parts, size, grows));
}

/** `parts` of a floating panel as they show at the `size` it was stretched to, which their own bounds round. */
export function shownParts(parts: Part[], size: Panel['size'], grows: Grows): Part[] {
  const { columns, rows } = partsBounds(parts);
  const by = { columns: agreed(size?.columns, columns) - columns, rows: agreed(size?.rows, rows) - rows };
  return by.columns === 0 && by.rows === 0 ? parts : fromOrigin(resizeParts(parts, by, grows));
}

/** Floating `panel` stretched to `size`, or as near to it as its parts get: these in whole cells, and the size as it is. */
export function resizedPanel(panel: Panel, size: Partial<Span>, grows: Grows): Panel {
  const { columns, rows } = partsBounds(panel.parts);
  const farthest = (by: number) => ({ columns: size.columns === undefined ? 0 : by, rows: size.rows === undefined ? 0 : by });
  const sized = (by: number, limit?: Limit) => partsBounds(resizeParts(panel.parts, farthest(by), grows, undefined, limit));
  const [least, most] = [sized(-unlimited), sized(unlimited, () => maxSpan)];
  const wanted = (axis: keyof Span) => Math.max(least[axis], Math.min(size[axis]!, most[axis]));
  const exact = { ...(size.columns !== undefined && { columns: wanted('columns') }), ...(size.rows !== undefined && { rows: wanted('rows') }) };
  const by = { columns: Math.round(exact.columns ?? columns) - columns, rows: Math.round(exact.rows ?? rows) - rows };
  return { ...panel, parts: fromOrigin(resizeParts(panel.parts, by, grows)), size: { ...panel.size, ...exact } };
}

const unlimited = 1000;

/**
 * How far each of `items` moves along the lines it is in, and by how much it grows: `growth` tells that of one that has
 * moved by `shift`. An item keeps its distance from what reaches the farthest before it.
 */
export function pushed<T>(
  items: readonly T[],
  { start, length, inLine }: { start: (item: T) => number; length: (item: T) => number; inLine: (a: T, b: T) => boolean },
  growth: (item: T, shift: number) => number
): ReadonlyMap<T, { shift: number; growth: number }> {
  const moved = new Map<T, { shift: number; growth: number }>();

  for (const item of [...items].sort((a, b) => start(a) - start(b))) {
    let before = -Infinity;
    let after = -Infinity;

    for (const [other, change] of moved) {
      const end = start(other) + length(other);

      if (end <= start(item) + rounding && inLine(item, other)) {
        before = Math.max(before, end);
        after = Math.max(after, end + change.shift + change.growth);
      }
    }

    const shift = before === -Infinity ? 0 : after - before;
    moved.set(item, { shift, growth: growth(item, shift) });
  }

  return moved;
}

/** How small a part of a panel gets. */
export const smallest = 2;

/** What a count of cells may lack for being whole, from working in pixels. */
export const rounding = 1e-6;
