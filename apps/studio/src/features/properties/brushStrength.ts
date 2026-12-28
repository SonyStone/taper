import type { Brush } from '@taperpaint/core/brush';
import { brushKind } from '../brush-library';
import { patchBrushSetting, propertyBrushSetting, type BrushSettingsOwner } from './brushSettingRules';
import { path } from './propertyPath';

/**
 * How much a stroke of `brush` does, which one control holds for every tool, as Photoshop's options bar has it in one
 * place: the brush's opacity, or the setting that takes its place in a tool that has none, Strength for Smudge, Blur and
 * Sharpen and Wet for a Mixer Brush.
 */
export function brushStrengthPath(brush: Partial<Pick<Brush, 'tool' | 'engine'>>) {
  const setting = strengthSetting(brush);
  return setting ? path.brush.setting(setting) : path.brush.opacity;
}

/** Reads and writes what {@link brushStrengthPath} names for the brush in use, as a fraction from 0 to 1. */
export function createBrushStrength(options: {
  brush: () => Brush;
  update: (patch: Partial<Brush>) => void;
  settings: Pick<BrushSettingsOwner, 'latest' | 'edit'>;
}) {
  return {
    read() {
      const setting = strengthSetting(options.brush());
      const view = options.settings.latest();
      return setting && view ? setting.read(view) / 100 : options.brush().opacity;
    },
    write(value: number) {
      const setting = strengthSetting(options.brush());
      if (!setting) {
        options.update({ opacity: value });
        return;
      }

      const view = options.settings.latest();
      if (view) {
        void options.settings.edit(patchBrushSetting(setting, view, value * 100));
      }
    }
  };
}

function strengthSetting(brush: Partial<Pick<Brush, 'tool' | 'engine'>>) {
  const id = strengthSettings[brushKind(brush)];
  const setting = id && propertyBrushSetting(id)?.setting;
  return setting && setting.kind === 'number' ? setting : undefined;
}

const strengthSettings: Partial<Record<ReturnType<typeof brushKind>, string>> = {
  smudge: 'abr-tool-strength',
  blur: 'abr-tool-strength',
  sharpen: 'abr-tool-strength',
  mixer: 'abr-tool-wetness'
};
