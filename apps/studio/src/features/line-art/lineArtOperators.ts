import { artSchema } from '@taperpaint/core/vectorArt';
import { z } from 'zod';
import type { AnyOperator } from '../../shared/operators/defineOperator';
import { defineOperatorsOf } from '../../shared/operators/defineOperatorsOf';
import type { LineArtLibrary } from './createLineArt';

export type LineArtOperatorContext = {
  /** Absent without a drawing. */
  lineArt?: LineArtLibrary;
};

/** The commands for drawings that lines are made of. */
export const lineArtOperators: readonly AnyOperator<LineArtOperatorContext>[] = defineOperatorsOf((context: LineArtOperatorContext) => context.lineArt, (operator) => [
  operator({
    id: 'shape.makeLineArt',
    label: 'Make a drawing for lines',
    description: 'Keeps the selected shapes as a drawing that lines can be made of, bent along them; it joins the list of line styles, and the shapes stay as they are.',
    when: (lineArt) => lineArt.canMake(),
    run: async (lineArt) => { await lineArt.make(); }
  }),
  operator({
    id: 'shape.setLineArt',
    label: 'Make lines of a drawing',
    description: 'Has the selected shapes, and the next line drawn, made of a drawing bent along the line: one of the list by its name, or one given in full. Null makes them plain lines again.',
    params: z.object({ art: z.union([artSchema, z.string()]).nullable() }),
    run: (lineArt, { art }) => {
      const chosen = typeof art === 'string' ? lineArt.find(art) : art;
      if (chosen === undefined) {
        throw new Error('There is no such drawing for lines any more.');
      }

      void lineArt.use(chosen);
    }
  }),
  operator({
    id: 'shape.removeLineArt',
    label: 'Take a drawing for lines off the list',
    description: 'Lines that are made of it stay as they are.',
    params: z.object({ name: z.string() }),
    run: async (lineArt, { name }) => { await lineArt.remove(name); }
  })
]);
