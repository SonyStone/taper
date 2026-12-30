import { z } from 'zod';
import type { Brush } from './brush';
import { record } from './protocol/predicates';
import { validBrush } from './protocol/validBrush';
import type { PrintLook } from './strokePrint';

const finite = z.number().finite();
const channel = z.number().min(0).max(1);

/** What a brush has besides its color and its size, which are those of the line it paints. */
export type LineBrushSettings = Omit<Brush, 'color' | 'size'>;

/**
 * The brush that paints a line of a layer of strokes, as if a pen had gone along it. An eraser takes away what the
 * strokes under it painted, and a tool that smears or blurs changes it.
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
  /**
   * How far the stroke was moved since it was painted, in whole pixels: its grain, which otherwise lies still on the
   * drawing, went along. Only a stroke with a {@link printLook} has it.
   */
  moved: z.object({ x: z.number().int(), y: z.number().int() }).optional(),
  /** It colors what the strokes under it painted and leaves the rest clear, as drawn on a layer with locked alpha. */
  keepsAlpha: z.literal(true).optional(),
  /**
   * The paint a Mixer Brush had on it as the stroke began, where that was not what a brush just chosen has: how much was
   * left, the color of all of it, whether nothing was picked up yet, and where more than that is needed the image of its
   * two wells, one under the other, which is among `images`; see `MixerStart`.
   */
  mixer: z.object({
    remaining: z.number().min(0).max(1), reservoir: z.tuple([channel, channel, channel, channel]).optional(), clean: z.literal(true).optional(),
    wells: z.string().min(1).max(512).optional()
  }).optional(),
  /**
   * The box around what its marks reach on the drawing, which the engine fills in as it paints the line. A line that was
   * changed since still has the one from before.
   */
  painted: z.object({ left: finite, top: finite, right: finite, bottom: finite }).optional(),
  /** That box is only foreseen, and holds all of its marks but may be larger, until the brush was followed along the line. */
  foreseen: z.literal(true).optional()
});

export type LineBrush = z.infer<typeof lineBrushSchema>;

/** The options of the Photoshop tool that `brush` is, if it is one. */
function toolOf(brush: Pick<Brush, 'engine'>): Record<string, unknown> | undefined {
  const values = brush.engine?.id === 'abr' && record(brush.engine.settings) ? brush.engine.settings.values : undefined;
  return record(values) && record(values.tool) ? values.tool : undefined;
}

/**
 * What `brush` takes from the paint under it: `smear` for Smudge and the Mixer Brush, which carry it along, and `filter`
 * for Blur and Sharpen, which change it in place; undefined for one that only paints or erases.
 */
export function brushReads(brush: Pick<Brush, 'engine'>): 'smear' | 'filter' | undefined {
  const type = toolOf(brush)?.type;
  return type === 'SmTl' || type === 'MixB' ? 'smear' : type === 'BlTl' || type === 'ShTl' ? 'filter' : undefined;
}

/** A brush with the tip and the marks of `settings`, those of a Photoshop tool, that lays its full paint with them. */
export function paintingAs(settings: LineBrushSettings): LineBrushSettings {
  const { engine } = settings;
  const own = engine && record(engine.settings) ? engine.settings : {};
  const values = record(own.values) ? own.values : {};
  const tool = { ...toolOf(settings), type: 'PbTl', mode: 'Nrml', opacity: 100, flow: 100 };
  return { ...settings, opacity: 1, flow: 1, engine: { ...engine!, settings: { ...own, values: { ...values, tool } } } };
}

/** Whether `brush` takes away what the strokes under it painted. */
export function brushErases(brush: Pick<Brush, 'engine' | 'tool'>): boolean {
  return (toolOf(brush)?.type ?? (brush.tool === 'eraser' ? 'ErTl' : undefined)) === 'ErTl';
}

/**
 * How what `brush` paints goes over what is under it, for one that paints the same whatever that is; undefined for one
 * that smears or blurs it, or takes its color from it.
 */
export function printLook({ settings, keepsAlpha }: Pick<LineBrush, 'settings' | 'keepsAlpha'>): PrintLook | undefined {
  const tool = toolOf(settings);
  if (brushReads(settings) || (tool?.type === 'PcTl' && tool.autoErase)) {
    return undefined;
  }

  const own = settings.engine && record(settings.engine.settings) ? settings.engine.settings.blendMode : undefined;
  const mode = tool && typeof own === 'string' ? own : 'Nrml';
  return { mode, linear: settings.mixing === 'linear', erases: brushErases(settings) || mode === 'Cler', keepsAlpha: !!keepsAlpha };
}

/** Whether `brush` is a Mixer Brush, which goes on with the paint that strokes before left on it. */
export function isMixer(brush: Pick<Brush, 'engine'>): boolean {
  return toolOf(brush)?.type === 'MixB';
}

/**
 * Why `brush` cannot paint a stroke that is kept and painted anew, or undefined where it can. `held` says that Alt is
 * held, which has an eraser bring back what was there before.
 */
export function lineBrushRefusal(brush: Pick<Brush, 'engine'>, held = false): string | undefined {
  const tool = toolOf(brush);
  if (tool?.type === 'ErTl' && (tool.eraseToHistory || held)) {
    return 'Erase to History cannot be kept as a stroke. Use a brush or an eraser, or a layer of pixels.';
  }

  return tool?.type === 'ErTl' && tool.eraserMode === 3
    ? 'The Block eraser cannot be kept as a stroke. Use another eraser, or a layer of pixels.' : undefined;
}
