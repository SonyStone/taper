import type { AbrBrushSettings } from '@taperpaint/abr-paint/engine';
import { defaultStrokeSettings, type StrokeSettings } from '@taperpaint/core/strokeSettings';
import { brushSchema, type BrushDocument } from '@taperpaint/core/paintbrush/document';
import { documentFormValues } from './abrDocument';
import type { BrushPreset } from './brushPresets';

/**
 * The tips' hardness, and the id of the coverage it makes: the digest an edit of the document would give the same tip,
 * so that a preset whose edits are taken back is the saved one again.
 */
const tips = {
  soft: { hardness: 0.3, resource: '6f49e7523a6bbc21666bcffe245a841f523444a7a9309b1311ff4aabf486c609' },
  feathered: { hardness: 0, resource: 'ef465e9058d510ad0b5b9fcd94a562427e0206a86f37729b42034552e5a7408e' }
};

/** Photoshop's code of Pen Pressure in a dynamic's control. */
const penPressure = 2;

/**
 * The built-in tools that work on the paint that is there. They are Photoshop's tools, which the ABR renderer draws, so
 * each is a brush document like an imported one, and all of its settings can be edited. Pressing harder makes them
 * stronger. Their tip is made from its hardness when it is first used; see `BrushLibrary.resources`.
 */
export const retouchPresets: readonly BrushPreset[] = [
  retouchPreset('builtin:smudge', 'Smudge', {
    tool: 'smudge',
    size: 48,
    tip: 'soft',
    spacing: 0.08,
    options: { strength: 60 },
    pressure: 'opacityDynamics'
  }),
  retouchPreset('builtin:blur', 'Blur', {
    tool: 'blur',
    size: 72,
    tip: 'feathered',
    // Each mark softens by a pixel or so: it takes many to see.
    spacing: 0.04,
    options: { strength: 100 },
    pressure: 'flowDynamics'
  }),
  retouchPreset('builtin:sharpen', 'Sharpen', {
    tool: 'sharpen',
    size: 72,
    tip: 'feathered',
    spacing: 0.06,
    options: { strength: 80, detailBoost: true },
    pressure: 'flowDynamics'
  }),
  retouchPreset('builtin:mixer', 'Mixer brush', {
    tool: 'mixer',
    size: 48,
    tip: 'soft',
    spacing: 0.08,
    options: { wetness: 80, dryness: 50, mix: 80, autoFill: true, autoClean: true },
    pressure: 'flowDynamics'
  })
];

function retouchPreset(
  id: string,
  name: string,
  { tool, size, tip, spacing, options, pressure }: {
    tool: 'smudge' | 'blur' | 'sharpen' | 'mixer';
    size: number;
    tip: keyof typeof tips;
    /** The distance between marks, as a fraction of the size. */
    spacing: number;
    /** The tool's own options under Photoshop's names, `dryness` for Load and `detailBoost` for Protect Detail. */
    options: Record<string, number | boolean>;
    /** What of a mark the pen's pressure drives. */
    pressure: 'opacityDynamics' | 'flowDynamics';
  }
): BrushPreset {
  const { hardness, resource } = tips[tip];
  const stroke: StrokeSettings = defaultStrokeSettings();
  const { mode, ...levels } = stroke;
  const document: BrushDocument = brushSchema.parse({
    id,
    name,
    definition: {
      tool,
      tips: { primary: { kind: 'ellipse', angleDeg: 0, roundness: 1, hardness } },
      sequence: { order: 'cycle', tips: ['primary'] },
      size,
      placement: { law: 'photoshop-v1', spacing },
      stroke: { smoothing: mode, ...levels },
      extensions: {
        'photoshop.tool.v1': {
          impact: 'appearance',
          value: Object.fromEntries(Object.entries(options).map(([key, value]) => [`toolOptions.${key}`, value]))
        },
        'photoshop.transfer.v1': {
          impact: 'appearance',
          value: { transferEnabled: true, [`${pressure}.control`]: penPressure }
        }
      }
    }
  });
  const settings: AbrBrushSettings = {
    tipId: resource,
    values: documentFormValues(document),
    blendMode: 'Nrml',
    secondaryColor: '#ffffff'
  };

  return {
    id,
    name,
    settings: {
      tool: 'brush',
      size,
      spacing,
      opacity: 1,
      flow: 1,
      stroke,
      engine: { id: 'abr', settings }
    },
    abrDocument: JSON.stringify(document),
    assetIds: [],
    resourceIds: [resource],
    builtIn: true
  };
}
