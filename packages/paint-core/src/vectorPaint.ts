import { z } from 'zod';
import type { Point } from './camera';
import { applyMatrix, invertMatrix, multiplyMatrix, type ShapeMatrix } from './shapeMatrix';

const finite = z.number().finite();

/** `#rrggbb` in sRGB. */
export const colorSchema = z.string().regex(/^#[0-9a-f]{6}$/i);

/**
 * Colors that run into each other over a shape: `linear` along a line, `radial` outwards from a point. `matrix` puts
 * the gradient on the drawing from a space of its own, where it runs from (0, 0) to (1, 0) or from (0, 0) to the circle
 * around it that goes through there, and so it may be slanted and stretched. It lies on the drawing and not in the space
 * of the outline: whatever moves the shape takes it along (see {@link movedPaint}), and changing the outline leaves it.
 *
 * The first color goes on before the first stop and the last one after the last. Between two stops channels are mixed
 * as they are encoded in sRGB, and `alpha` apart from them, as SVG and a canvas do it.
 */
const gradientSchema = z.object({
  kind: z.enum(['linear', 'radial']),
  stops: z.array(z.object({
    at: finite.min(0).max(1), color: colorSchema,
    /** How much it covers; all of it by default. */
    alpha: finite.min(0).max(1).optional()
  })).min(2).max(1_000).refine((stops) => stops.every(({ at }, index) => !index || at >= stops[index - 1]!.at), {
    message: 'The colors of a gradient are out of order.'
  }),
  matrix: z.tuple([finite, finite, finite, finite, finite, finite]),
  /** Where within the circle a radial one starts, in its own space, if not in the middle. */
  focus: z.object({ x: finite, y: finite }).refine(({ x, y }) => Math.hypot(x, y) < 1, { message: 'A gradient starts outside of its circle.' }).optional()
});

/** What a fill or a line is painted with: one color, or a gradient. */
export const paintSchema = z.union([colorSchema, gradientSchema]);

export type Gradient = z.infer<typeof gradientSchema>;
export type GradientStop = Gradient['stops'][number];
export type Paint = z.infer<typeof paintSchema>;

export function isGradient(paint: Paint | undefined): paint is Gradient {
  return typeof paint === 'object';
}

/** One color in place of `paint`, for what has no gradients: the first of them. */
export function plainColor(paint: Paint): string {
  return isGradient(paint) ? paint.stops[0]!.color : paint;
}

/** Whether two paints look the same everywhere. */
export function samePaint(a: Paint | undefined, b: Paint | undefined): boolean {
  if (!isGradient(a) || !isGradient(b)) {
    return a === b;
  }

  return a.kind === b.kind && a.matrix.every((value, index) => value === b.matrix[index]) &&
    a.focus?.x === b.focus?.x && a.focus?.y === b.focus?.y && a.stops.length === b.stops.length &&
    a.stops.every(({ at, color, alpha = 1 }, index) => {
      const other = b.stops[index]!;
      return at === other.at && color === other.color && alpha === (other.alpha ?? 1);
    });
}

/** `paint` taken along as `by` moves, turns and scales the drawing under it. */
export function movedPaint(paint: Paint, by: ShapeMatrix): Paint {
  return isGradient(paint) ? { ...paint, matrix: multiplyMatrix(by, paint.matrix) } : paint;
}

/** The `matrix` of a gradient that runs from `start` to `end`, as wide as it is long. */
export function gradientMatrix(start: Point, end: Point): ShapeMatrix {
  const [x, y] = [end.x - start.x, end.y - start.y];
  return [x, y, -y, x, start.x, start.y];
}

/** Where on the drawing a gradient starts, where it ends, and where its circle is reached across from that. */
export function gradientEnds({ matrix }: Gradient): { start: Point; end: Point; side: Point } {
  return { start: applyMatrix(matrix, { x: 0, y: 0 }), end: applyMatrix(matrix, { x: 1, y: 0 }), side: applyMatrix(matrix, { x: 0, y: 1 }) };
}

/** `gradient` running from `start` to `end`, turned and scaled as a whole. One without length is put there anew. */
export function placedGradient(gradient: Gradient, start: Point, end: Point): Gradient {
  const before = gradientEnds(gradient);
  const back = invertMatrix(gradientMatrix(before.start, before.end));
  const next = gradientMatrix(start, end);
  return { ...gradient, matrix: back ? multiplyMatrix(multiplyMatrix(next, back), gradient.matrix) : next };
}

/** What a gradient shows at `at`, 0 where it starts and 1 where it ends. */
export function gradientColor(stops: readonly GradientStop[], at: number): Required<Omit<GradientStop, 'at'>> {
  const next = stops.findIndex((stop) => stop.at > at);
  const [from, to] = [stops[Math.max(0, (next < 0 ? stops.length : next) - 1)]!, stops[next < 0 ? stops.length - 1 : next]!];
  const share = to.at > from.at ? Math.max(0, Math.min(1, (at - from.at) / (to.at - from.at))) : 0;
  const mix = (a: number, b: number) => a + (b - a) * share;
  const [a, b] = [from, to].map(({ color }) => channels(color)) as [number[], number[]];
  return {
    color: `#${a.map((channel, index) => Math.round(mix(channel, b[index]!)).toString(16).padStart(2, '0')).join('')}`,
    alpha: mix(from.alpha ?? 1, to.alpha ?? 1)
  };
}

/** The sRGB channels of a color, from 0 to 255. */
export function channels(color: string): number[] {
  return [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
}
