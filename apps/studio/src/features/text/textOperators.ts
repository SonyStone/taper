import { z } from 'zod';
import type { AnyOperator } from '../../shared/operators/defineOperator';
import { defineOperatorsOf } from '../../shared/operators/defineOperatorsOf';
import { lineHeights, textAligns, textSizes, trackings, type Text } from './createText';

export type TextOperatorContext = {
  /** Absent without a drawing. */
  text?: Text;
};

/** The commands of the text tool. */
export const textOperators: readonly AnyOperator<TextOperatorContext>[] = defineOperatorsOf((context: TextOperatorContext) => context.text, (operator) => [
  operator({
    id: 'text.configure',
    label: 'Configure text',
    description: 'Chooses how the text being written, the selected text and the next text look.',
    params: z.object({
      font: z.string().min(1).max(200), weight: z.number().int().min(1).max(1000), size: z.number().min(textSizes.min).max(textSizes.max),
      lineHeight: z.number().min(lineHeights.min).max(lineHeights.max), align: z.enum(textAligns),
      tracking: z.number().min(trackings.min).max(trackings.max),
      bold: z.boolean(), italic: z.boolean(), underline: z.boolean(), strike: z.boolean()
    }).partial(),
    run: (text, patch) => text.style(patch)
  }),
  operator({
    id: 'text.takeLine',
    label: 'Text on the line',
    description: 'Starts text along the line of the selected shape, or puts the selected text on the line of the shape selected with it. The text gets a line of its own, and the shape stays.',
    when: (text) => text.lineOffer() !== undefined,
    run: (text) => text.takeLine()
  }),
  operator({
    id: 'text.setLine',
    label: 'Place text on its line',
    description: 'Turns text on a line over to the other side of it, or changes how many pixels over the line it stands.',
    params: z.object({ flipped: z.boolean(), lift: z.number().min(-1_000_000).max(1_000_000) }).partial(),
    when: (text) => text.line() !== undefined,
    run: (text, patch) => text.setLine(patch)
  }),
  operator({
    id: 'text.leaveLine',
    label: 'Take text off its line',
    description: 'Makes text on a line straight, where it was held on the line.',
    when: (text) => text.line() !== undefined,
    run: (text) => text.leaveLine()
  })
]);
