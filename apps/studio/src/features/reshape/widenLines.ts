import { curvePoint } from '@taperpaint/core/bezier';
import { createLineWidths, linePart, movedStops, type Sides, type WidthStop } from '@taperpaint/core/vectorWidths';
import { maxShare } from '../line-width';
import { curveCount, evenCurve, type PathLine } from '../pen';
import type { Push } from './pushLines';
import type { Rub } from './rubLines';

/**
 * Makes a line wider where it is rubbed, or for `way` -1 thinner by a share of what it is, so that it never goes away. `step` is how far apart the places
 * are that it looks at.
 */
export function widenedLine(line: PathLine, way: 1 | -1, step: number): Rub {
  const parts = Array.from({ length: curveCount(line) }, (_, index) => linePart(evenCurve(line, index), index, index + 1));
  const before = line.widths ?? [];
  const widths = createLineWidths(parts, before, line.closed);
  const count = Math.min(4_000, Math.max(8, Math.ceil(widths.whole / step)));
  const places = Array.from({ length: parts.length ? count + 1 : 0 }, (_, index) => {
    const length = (widths.whole * index) / count;
    const at = widths.placeAt(length);
    const part = Math.min(parts.length - 1, Math.floor(at));
    return { length, at, point: curvePoint(parts[part]!.curve, at - part), sides: before.length ? widths.sidesAt(length) : { left: 1, right: 1 }, moved: false };
  });

  return {
    dab({ center, radius }: Push) {
      for (const place of places) {
        const share = ((place.point.x - center.x) ** 2 + (place.point.y - center.y) ** 2) / radius ** 2;
        if (share < 1) {
          const change = strength * (1 - share) ** 2;
          const grown = (side: number) => (way > 0 ? Math.min(maxShare, side + change) : side * (1 - change));
          place.sides = { left: grown(place.sides.left), right: grown(place.sides.right) };
          place.moved = true;
        }
      }
    },
    touched: () => places.some(({ moved }) => moved),
    result() {
      const [first, last] = [places.findIndex(({ moved }) => moved), places.findLastIndex(({ moved }) => moved)];
      if (first < 0) {
        return line;
      }

      // The line keeps its width from just beside what was rubbed.
      const [from, to] = [Math.max(0, first - 1), Math.min(places.length - 1, last + 1)];
      const stops = [
        ...before.filter(({ at }) => at < places[from]!.at || at > places[to]!.at),
        ...fewest(places.slice(from, to + 1)).map(({ at, sides }): WidthStop => ({ at, ...sides }))
      ];
      const next = movedStops(stops, ({ at }) => at);
      // The end of a closed line is its start.
      const own = line.closed && next.length > 1 && next[0]!.at === 0 && next.at(-1)!.at >= parts.length - 1e-9 ? next.slice(0, -1) : next;
      const { widths: _, ...rest } = line;
      return own.every(({ left, right }) => left === 1 && right === 1) ? rest : { ...rest, widths: own };
    }
  };
}

/** The fewest of `places`, the first and the last among them, between which the width of the others goes evenly. */
function fewest<Place extends { length: number; sides: Sides }>(places: readonly Place[]): Place[] {
  const [first, last] = [places[0]!, places.at(-1)!];
  let [worst, most] = [0, tolerance];
  places.forEach(({ length, sides }, index) => {
    const share = (length - first.length) / (last.length - first.length || 1);
    const off = (side: keyof Sides) => Math.abs(first.sides[side] + (last.sides[side] - first.sides[side]) * share - sides[side]);
    const farther = Math.max(off('left'), off('right'));
    if (farther > most) {
      [worst, most] = [index, farther];
    }
  });
  return worst ? [...fewest(places.slice(0, worst + 1)).slice(0, -1), ...fewest(places.slice(worst))] : [first, last];
}

/** How much of the width of the line one dab adds in its middle, or takes away of what is left. */
const strength = 0.15;
/** How far the width may be from what was rubbed, as a share of that of the line. */
const tolerance = 0.03;
