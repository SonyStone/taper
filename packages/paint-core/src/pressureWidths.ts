import type { Sample } from './brush';
import { createLineWidths, movedStops, type LinePart, type WidthStop } from './vectorWidths';

/**
 * How wide a line gets where the pen that drew it pressed more or less: as few stops as keep to that within a few
 * hundredths of the width, or within `evenness` of it. `parts` are the curves made of `drawn`, which go the same way for
 * the same length. `width` is the share of the full width that a pressure makes.
 */
export function pressureWidths(
  drawn: readonly Sample[], parts: readonly LinePart[], closed: boolean,
  { width: widthAt = widthOf, evenness = 0.05 }: { width?: (pressure: number) => number; evenness?: number } = {}
): WidthStop[] {
  const widths = createLineWidths(parts, [], closed);
  const lengths = [0];
  drawn.slice(1).forEach(({ x, y }, index) => lengths.push(lengths[index]! + Math.hypot(x - drawn[index]!.x, y - drawn[index]!.y)));
  const whole = lengths.at(-1)! || 1;
  const marks = drawn.map(({ pressure }, index) => ({ along: lengths[index]! / whole, width: widthAt(pressure) }));
  return movedStops(
    simplified(marks, evenness).map(({ along, width }) => ({ at: widths.placeAt(along * widths.whole), left: width, right: width })), ({ at }) => at
  );
}

/** The share of the full width that `pressure` makes: a pen that barely touches leaves a hairline, not nothing. */
export function widthOf(pressure: number) {
  return hairline + (1 - hairline) * Math.min(1, Math.max(0, pressure));
}

type Mark = { along: number; width: number };

/** Those of `marks` that lines between them pass the others by no more than `evenness` with. */
function simplified(marks: readonly Mark[], evenness: number): Mark[] {
  const kept = new Set([0, marks.length - 1]);
  const spans: [number, number][] = [[0, marks.length - 1]];
  while (spans.length) {
    const [from, to] = spans.pop()!;
    const [a, b] = [marks[from]!, marks[to]!];
    let [worst, off] = [0, evenness];
    for (let index = from + 1; index < to; index++) {
      const { along, width } = marks[index]!;
      const away = Math.abs(a.width + ((b.width - a.width) * (along - a.along)) / (b.along - a.along || 1) - width);
      if (away > off) {
        [worst, off] = [index, away];
      }
    }

    if (worst) {
      kept.add(worst);
      spans.push([from, worst], [worst, to]);
    }
  }

  return marks.filter((_, index) => kept.has(index));
}

const hairline = 0.06;
