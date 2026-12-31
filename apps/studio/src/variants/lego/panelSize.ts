import type { Part, Span, StretchResolver } from './board';

/** Whether a part may be stretched along `axis` as its panel is; see `partGrows`. */
export type Grows = (part: Part, axis: keyof Span) => boolean;

/** The parts that stretch as `stretch` tells. */
export const growing =
  (stretch: StretchResolver): Grows =>
  (part, axis) =>
    stretch(part)?.[axis] ?? false;

/**
 * `parts` of a panel after it is made `by` cells larger, or smaller where negative. The parts that can stretch do: in
 * every line of cells the longest of them takes the change, and what lies after it moves along. Buttons keep their size,
 * and a line of nothing but buttons stays as it is. A part stretches down to `least` cells, two without it, and up to
 * `most`, so the panel may end up less changed than asked; `partsBounds` tells its size.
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
    a.cell[across] < b.cell[across] + b.span[breadth] && b.cell[across] < a.cell[across] + a.span[breadth];
  const longest = (part: Part) =>
    grows(part, axis) &&
    parts.every((other) => other === part || !inLine(part, other) || !grows(other, axis) || other.span[axis] <= part.span[axis]);
  /** How far each part moved and by how much it grew, from the start of every line. */
  const moved = new Map<Part, { shift: number; growth: number }>();

  for (const part of [...parts].sort((a, b) => a.cell[along] - b.cell[along])) {
    const before = [...moved].filter(([other]) => inLine(part, other)).map(([, { shift, growth }]) => shift + growth);
    const shift = before.length > 0 ? Math.max(...before) : 0;
    const wanted = longest(part) ? by - shift : 0;
    const growth = by > 0 ? Math.max(0, Math.min(wanted, most(part, axis) - part.span[axis])) : Math.max(Math.min(0, wanted), Math.min(0, least(part, axis) - part.span[axis]));
    moved.set(part, { shift, growth });
  }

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

/** How small a part of a panel gets. */
export const smallest = 2;
