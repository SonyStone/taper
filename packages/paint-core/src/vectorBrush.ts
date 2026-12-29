import { z } from 'zod';
import type { Brush } from './brush';
import { record } from './protocol/predicates';
import { validBrush } from './protocol/validBrush';

const finite = z.number().finite();

/** What a brush has besides its color and its size, which are those of the line it paints. */
export type LineBrushSettings = Omit<Brush, 'color' | 'size'>;

/**
 * The brush that paints a line of a layer of strokes, as if a pen had gone along it. An eraser takes away what the
 * strokes under it painted.
 */
export const lineBrushSchema = z.object({
  /** What the brush was called where it was chosen from a list; a stroke drawn by hand does not say. */
  name: z.string().max(200).optional(),
  settings: z.custom<LineBrushSettings>((value) => record(value) && validBrush({ ...value, color: '#000000', size: 1 }), 'These are no settings of a brush.'),
  /** The images its engine reads, which have to be there for the line to be painted anew; see `BrushResource`. */
  images: z.array(z.string().min(1).max(512)).max(16),
  /** What its random parts follow, so that the line looks the same whenever it is painted. */
  seed: z.number().int().min(0).max(0xffff_ffff),
  /**
   * What the pen did that drew the line, which is painted from this, exactly as it was then, for as long as the line is
   * the one `of` stands for (see `geometryMark`). A line that was changed since is painted along its course.
   */
  trace: z.object({ of: z.string().max(32), input: z.string().max(8_000_000) }).optional(),
  /** How the pen was held, in degrees as `Sample` has them; upright where it does not say. */
  held: z.object({ tiltX: finite, tiltY: finite, rotation: finite.optional() }).optional(),
  /** How long the whole line took to draw, in milliseconds, for brushes that build up while they rest. */
  duration: finite.min(0).optional(),
  /** It colors what the strokes under it painted and leaves the rest clear, as drawn on a layer with locked alpha. */
  keepsAlpha: z.literal(true).optional(),
  /**
   * The box around what its marks reach on the drawing, which the engine fills in as it paints the line. A line that was
   * changed since still has the one from before.
   */
  painted: z.object({ left: finite, top: finite, right: finite, bottom: finite }).optional()
});

export type LineBrush = z.infer<typeof lineBrushSchema>;

/**
 * Why `brush` cannot paint a stroke that is kept and painted anew, or undefined where it can. `held` says that Alt is
 * held, which has an eraser bring back what was there before.
 */
export function lineBrushRefusal(brush: Pick<Brush, 'engine'>, held = false): string | undefined {
  const values = brush.engine?.id === 'abr' && record(brush.engine.settings) ? brush.engine.settings.values : undefined;
  const tool = record(values) && record(values.tool) ? values.tool : undefined;
  if (tool?.type === 'ErTl' && (tool.eraseToHistory || held)) {
    return 'Erase to History cannot be kept as a stroke. Use a brush or an eraser, or a layer of pixels.';
  }

  if (tool?.type === 'ErTl' && tool.eraserMode === 3) {
    return 'The Block eraser cannot be kept as a stroke. Use another eraser, or a layer of pixels.';
  }

  const name = typeof tool?.type === 'string' ? retouching[tool.type] : undefined;
  return name && `${name} cannot be kept as a stroke yet. Use a brush or an eraser, or a layer of pixels.`;
}

/** Tools that change the paint under them, by type, with their names. */
const retouching: Record<string, string> = { SmTl: 'Smudge', MixB: 'The Mixer Brush', BlTl: 'Blur', ShTl: 'Sharpen' };
