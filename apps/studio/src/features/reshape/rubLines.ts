import type { Point } from '@taperpaint/core/camera';
import type { PathLine } from '../pen';
import type { Push, SampledLine } from './pushLines';
import { smoothedLine } from './smoothLines';
import { widenedLine } from './widenLines';

/**
 * What the brush of the reshaping does to a line: pushes it along, turns or pinches it around the press as far as the drag
 * goes to a side, or changes it more the longer it is rubbed.
 */
export type ReshapeKind = (typeof reshapeKinds)[number];
export const reshapeKinds = ['push', 'twirl', 'pinch', 'smooth', 'widen', 'thin'] as const;
export type RubKind = Extract<ReshapeKind, 'smooth' | 'widen' | 'thin'>;

/** A line that is being rubbed. */
export type Rub = {
  /** Works on what lies in a circle, most in its middle. */
  dab: (circle: Push) => void;
  /** Whether any dab met the line. */
  touched: () => boolean;
  /** The line as it is now, `tolerance` off at most. A `rough` one is there sooner, and may have more points than it needs. */
  result: (tolerance: number, rough?: boolean) => PathLine;
};

/** Rubs `lines` along a drag from `start` on, as evenly however fast it goes. `step` is how far apart the lines are looked at. */
export function rubLines(lines: readonly SampledLine[], kind: RubKind, start: Point, radius: number, step: number) {
  const rubs = lines.map((sampled) => (kind === 'smooth' ? smoothedLine(sampled) : widenedLine(sampled.line, kind === 'widen' ? 1 : -1, step)));
  const spacing = radius / dabs;
  let last = start;
  const dab = (center: Point) => rubs.forEach((rub) => rub.dab({ center, radius }));
  dab(start);
  return {
    to(point: Point) {
      const length = Math.hypot(point.x - last.x, point.y - last.y);
      const count = Math.floor(length / spacing);
      const from = last;
      for (let index = 1; index <= count; index++) {
        const share = (index * spacing) / length;
        last = { x: from.x + (point.x - from.x) * share, y: from.y + (point.y - from.y) * share };
        dab(last);
      }
    },
    touched: () => rubs.some((rub) => rub.touched()),
    result: (tolerance: number, rough = false): PathLine[] => rubs.map((rub, index) => (rub.touched() ? rub.result(tolerance, rough) : lines[index]!.line))
  };
}

/** How many times a drag dabs on the way over half of the brush. */
const dabs = 6;
