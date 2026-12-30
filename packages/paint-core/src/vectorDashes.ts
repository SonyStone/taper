import { z } from 'zod';
import { splitCurve } from './bezier';
import type { LinePart, LineWidths } from './vectorWidths';

const finite = z.number().finite();

/** How a line is broken up. Its lengths are in widths of the line, so that a wider line has longer dashes. */
export const dashSchema = z.object({
  /** How long a dash is, the gap after it, the next dash, and so on, over and over. A dash without a length is a dot, or a square. */
  pattern: z.array(finite.min(0).max(1_000_000)).min(2).max(200)
    .refine(({ length }) => length % 2 === 0, { message: 'A dash has no gap after it.' })
    .refine((lengths) => lengths.some((_, index) => lengths[index]! > 0 && index % 2), { message: 'The dashes have no gaps.' }),
  /** How far into the pattern each line starts; 0 by default. */
  offset: finite.min(-1_000_000).max(1_000_000).optional(),
  /**
   * The pattern is made a little longer or shorter for each line, so that it goes around a closed one a whole number of
   * times and an open one ends with a dash. SVG files have no such thing.
   */
  fits: z.literal(true).optional()
});
export type LineDash = z.infer<typeof dashSchema>;

/** A stretch of a line that is painted: all of a closed one, or else open. */
export type Dash = { parts: readonly LinePart[]; closed: boolean };

/**
 * The dashes of a line that is `width` wide, in order. Where a closed line begins within a dash, that one comes first and
 * goes through the start. A line that would have more than `maxDashes` is painted without gaps.
 */
export function dashesOf({ parts, closed }: Dash, along: LineWidths, dash: LineDash, width: number): Dash[] {
  const { whole } = along;
  const { pattern, offset } = dashPattern(dash, whole, closed, width);
  const period = sum(pattern);
  if (!parts.length || !(whole > 0) || !(period > 0) || ((whole / period + 1) * pattern.length) / 2 > maxDashes) {
    return [{ parts, closed }];
  }

  // A dot needs a direction, which too short a line has not.
  const least = Math.min(width / 1000, whole);
  const spans: [from: number, to: number][] = [];
  const begin = -((offset % period) + period) % period;
  const last = closed ? whole - least / 2 : whole + least / 2;
  for (let round = 0; begin + round * period < last; round++) {
    let at = begin + round * period;
    for (let index = 0; index < pattern.length && at < last; index += 2) {
      const end = at + pattern[index]!;
      if (end > -least / 2 && (end > least / 2 || !pattern[index])) {
        const from = Math.min(Math.max(0, at), whole - least);
        spans.push([from, Math.min(whole, Math.max(end, from + least))]);
      }

      at = end + pattern[index + 1]!;
    }
  }

  const cut = createCutter(parts, along);
  const dashes = spans.map((span) => ({ parts: cut(...span), closed: false }));
  const [first, final] = [spans[0], spans.at(-1)];
  if (!closed || !first || first[0] > least / 2 || final![1] < whole - least / 2) {
    return dashes;
  }

  return spans.length === 1 ? [{ parts, closed }] : [{ parts: [...dashes.at(-1)!.parts, ...dashes[0]!.parts], closed: false }, ...dashes.slice(1, -1)];
}

/** The pattern of `dash` on a line `whole` long and `width` wide, and how far into it the line starts, in the units of those. */
export function dashPattern({ pattern, offset = 0, fits }: LineDash, whole: number, closed: boolean, width: number): { pattern: number[]; offset: number } {
  const period = sum(pattern) * width;
  // An open line ends with a dash, without the gap after it.
  const spare = closed ? 0 : pattern.at(-1)! * width;
  let scale = 1;
  if (fits && whole > 0) {
    const rounds = Math.max(1, Math.round((whole + spare) / period));
    // Dots at both ends need two of them.
    scale = whole / (rounds * period - spare || 2 * period - spare);
  }

  return { pattern: pattern.map((length) => length * width * scale), offset: offset * width * scale };
}

/** How many dashes a line may have, which is more than can be told apart. */
export const maxDashes = 20_000;

/** Cuts stretches out of a line, by where they start and end along it, one after another. */
function createCutter(parts: readonly LinePart[], along: LineWidths) {
  let index = 0;
  return (start: number, end: number): LinePart[] => {
    const [from, to] = [along.placeAt(start), along.placeAt(end)];
    while (index < parts.length - 1 && parts[index]!.to <= from) {
      index++;
    }

    const found: LinePart[] = [];
    for (let at = index; at < parts.length && (at === index || parts[at]!.from < to); at++) {
      const part = parts[at]!;
      const [a, b] = [Math.max(from, part.from), Math.min(to, part.to)];
      // Of a dot at a corner rounding would leave a splinter on its other side, which has no direction.
      if (b - a > splinter * (part.to - part.from)) {
        found.push(piece(part, a, b));
      }
    }

    return found;
  };
}

/** `part` between two places of it. */
function piece(part: LinePart, from: number, to: number): LinePart {
  const run = part.to - part.from;
  const [start, end] = [(from - part.from) / run, (to - part.from) / run];
  const shorter = end < 1 ? splitCurve(part.curve, end)[0] : part.curve;
  return { ...part, from, to, curve: start > 0 ? splitCurve(shorter, start / end)[1] : shorter };
}

/** The share of a curve that is no part of a dash any more. */
const splinter = 1e-7;

function sum(lengths: readonly number[]) {
  return lengths.reduce((all, length) => all + length, 0);
}
