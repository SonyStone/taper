import { record } from '@taperpaint/abr-brush/form';
import type { Brush } from '@taperpaint/core/brush';
import type { SketchIconName } from '../../shared/ui/SketchIcon';

/**
 * What strokes of `brush` do to a drawing, by the Photoshop tool it was made for: most brushes paint (`brush`), a
 * `pencil` with hard edges, and the others work on the paint that is there. Paint's own brushes paint or erase.
 */
export function brushKind(brush: Partial<Pick<Brush, 'tool' | 'engine'>>) {
  if (brushErases(brush)) {
    return 'eraser';
  }

  const tool = brush.engine?.id === 'abr' ? record(record(record(brush.engine.settings).values).tool).type : undefined;
  return typeof tool === 'string' && Object.hasOwn(kinds, tool) ? kinds[tool as keyof typeof kinds] : 'brush';
}

/** The icon of a kind of brush; none for one that paints, which its sample stroke shows. */
export const brushKindIcons = {
  brush: undefined, pencil: 'pencil', eraser: 'erase', smudge: 'smudge', mixer: 'mixer', sharpen: 'sharpen', blur: 'blur'
} as const satisfies Record<ReturnType<typeof brushKind>, SketchIconName | undefined>;

/** Whether `brush` works on the paint that is there, as Smudge, Blur, Sharpen and a Mixer Brush do, rather than paints or erases. */
export function brushRetouches(brush: Parameters<typeof brushKind>[0]) {
  return ['smudge', 'mixer', 'sharpen', 'blur'].includes(brushKind(brush));
}

const kinds = { PcTl: 'pencil', SmTl: 'smudge', MixB: 'mixer', ShTl: 'sharpen', BlTl: 'blur' } as const;

/**
 * Whether strokes of `brush` erase rather than paint: Paint's eraser (`tool: 'eraser'`), an ABR brush in the Clear
 * mode, as the eraser makes of a brush it erases with (`clearAbrBrush`), and a Photoshop Eraser Tool preset. A preview
 * of such a brush needs paint under it to show anything.
 */
export function brushErases(brush: Partial<Pick<Brush, 'tool' | 'engine'>>) {
  if (brush.tool === 'eraser') {
    return true;
  }

  if (brush.engine?.id !== 'abr') {
    return false;
  }

  const settings = record(brush.engine.settings);
  const tool = record(record(settings.values).tool);
  return settings.blendMode === 'Cler' || tool.type === 'ErTl' || tool.mode === 'Cler';
}
