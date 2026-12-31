import type { Point } from '@taperpaint/core/camera';
import type { LineArt } from '@taperpaint/core/vectorArt';
import { isGradient } from '@taperpaint/core/vectorPaint';
import { filledParts, placedOutline, type Curves, type VectorShape } from '@taperpaint/core/vectorShapes';
import { outlined } from '../shapes';

/**
 * `shapes`, bottom to top, as a drawing for lines: from its left side to its right one along the line, and as high as the
 * line is wide. Throws for what cannot be bent.
 */
export async function artOf(shapes: readonly VectorShape[], name: string): Promise<LineArt> {
  // A line bends as the area that it covers.
  const plain = (await Promise.all(shapes.map((shape) => (shape.stroke ? outlined(shape, 'line') : [shape])))).flat();
  const areas = plain.flatMap((shape) => {
    if (shape.opacity !== undefined) {
      throw new Error('A drawing along a line covers what is under it. Give these shapes their full opacity.');
    }

    if (shape.soft !== undefined) {
      throw new Error('Soft edges do not bend along a line. Give these shapes sharp ones.');
    }

    return filledParts(shape).map(({ fill, part }) => {
      if (isGradient(fill)) {
        throw new Error('Gradients do not bend along a line. Give these shapes plain colors.');
      }

      return { color: fill, curves: placedOutline(part).filter(({ curves }) => curves.length > 1) };
    });
  }).filter(({ curves }) => curves.length);
  const points = areas.flatMap(({ curves }) => curves.flatMap(({ start, curves }) => [start, ...curves.flat()]));
  const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
  const span = (values: readonly number[]) => values.reduce(([least, most], value) => [Math.min(least, value), Math.max(most, value)] as const, [Infinity, -Infinity] as const);
  const [[left, right], [top, bottom]] = [span(xs), span(ys)];
  const [width, height] = [right - left, bottom - top];
  if (!(width > 0) || !(height > 0)) {
    throw new Error('These shapes have no area to make a drawing for lines of.');
  }

  const placed = ({ x, y }: Point) => [short((x - left) / height), short((y - (top + bottom) / 2) / height)];
  return {
    name, length: width / height,
    parts: areas.map(({ color, curves }) => ({ color, contours: curves.map(closed).map(({ start, curves }) => [...placed(start), ...curves.flat().flatMap(placed)]) }))
  };
}

/** `outline` with a last side back to where it starts, which a fill has too. */
function closed({ start, curves, ...outline }: Curves): Curves {
  const end = curves.at(-1)![2];
  return { ...outline, start, curves: end.x === start.x && end.y === start.y ? curves : [...curves, [end, start, start]] };
}

/** A hundred-thousandth of the width of a line is less than shows on the widest one. */
function short(value: number) {
  return Math.round(value * 1e5) / 1e5;
}
