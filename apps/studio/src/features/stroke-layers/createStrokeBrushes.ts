import { record } from '@taperpaint/abr-brush/form';
import type { Brush } from '@taperpaint/core/brush';
import { lineBrushRefusal } from '@taperpaint/core/vectorBrush';
import { ok, type Result } from 'neverthrow';
import type { PaintError } from '../../shared/errors';
import type { createBrushTools } from '../brush';
import { applyPreset, type BrushLibrary } from '../brush-library';
import type { PaintEngine } from '../engine';
import type { StrokeBrush } from '../shapes';

/**
 * The brushes that strokes of a layer can be painted with: the one in use and those used before it. A stroke takes a
 * brush as it is then, with its changes, and the drawing keeps the images it needs, whatever becomes of the preset.
 */
export function createStrokeBrushes(options: {
  tools: Pick<ReturnType<typeof createBrushTools>, 'preset' | 'presets' | 'slotBrush' | 'asDrawn' | 'editedResources'>;
  library: Pick<BrushLibrary, 'find' | 'resources'>;
  /** Presets that painted before, the latest first. */
  recent: () => readonly string[];
  engine: Pick<PaintEngine, 'putResources'>;
}) {
  const { tools, library, engine } = options;
  return {
    /** The brushes to choose from, the one in use first; those that cannot paint a stroke that is kept are left out. */
    choices: (): { id: string; name: string }[] => [tools.preset(), ...options.recent()].flatMap((id) => {
      const preset = library.find(id);
      return preset && !preset.unavailable && !lineBrushRefusal(preset.settings) ? [{ id, name: preset.name }] : [];
    }),

    /** The brush in use, whose images the engine has; undefined for one that cannot paint a stroke that is kept. */
    inUse(): StrokeBrush | undefined {
      const brush = tools.slotBrush('brush');
      return lineBrushRefusal(brush) ? undefined : strokeBrush(tools.presets()[0]?.name, brush);
    },

    /** The preset `id` as it draws now, once the engine has its images. */
    async choose(id: string): Promise<Result<StrokeBrush | undefined, PaintError>> {
      const preset = library.find(id);
      if (!preset) {
        return ok(undefined);
      }

      const held = tools.slotBrush('brush');
      const edited = tools.editedResources(id);
      const images = edited ? ok([...edited]) : await library.resources(preset);
      const put = images.isErr() ? images : await engine.putResources(images.value);
      return put.map(() => strokeBrush(preset.name, tools.presets()[0]?.id === id ? held : applyPreset(held, tools.asDrawn(preset))));
    }
  };
}

function strokeBrush(name: string | undefined, { color: _, size, ...settings }: Brush): StrokeBrush {
  return { ...(name !== undefined && { name }), settings, images: imagesOf(settings.engine), size };
}

/** The images an engine reads as it paints, by id. */
function imagesOf(engine: Brush['engine']): string[] {
  const settings = engine?.id === 'abr' && record(engine.settings);
  return settings ? [...new Set([settings.tipId, settings.patternId, settings.dualId].filter((id) => typeof id === 'string'))] : [];
}
