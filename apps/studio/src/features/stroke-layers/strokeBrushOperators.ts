import { z } from 'zod';
import type { AnyOperator } from '../../shared/operators/defineOperator';
import { defineOperatorsOf } from '../../shared/operators/defineOperatorsOf';
import type { Shapes } from '../shapes';

export type StrokeBrushOperatorContext = {
  /** Absent without a drawing. */
  strokeBrushes?: { use: (preset: string) => Promise<unknown> };
  shapes?: Pick<Shapes, 'chosen'>;
};

/** The commands for the brushes of strokes. */
export const strokeBrushOperators: readonly AnyOperator<StrokeBrushOperatorContext>[] = defineOperatorsOf((context: StrokeBrushOperatorContext) => context.strokeBrushes, (operator) => [
  operator({
    id: 'shape.setBrush',
    label: 'Change the brush of strokes',
    description: 'Paints the selected strokes of a layer of strokes with a brush by its preset id, at the size it has.',
    params: z.object({ preset: z.string() }),
    when: (_brushes, _params, { shapes }) => !!shapes?.chosen().some(({ stroke }) => stroke?.brush),
    run: async (brushes, { preset }) => { await brushes.use(preset); }
  })
]);
