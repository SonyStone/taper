import { z } from 'zod';
import type { AnyOperator } from '../../shared/operators/defineOperator';
import { defineOperatorsOf } from '../../shared/operators/defineOperatorsOf';
import type { Trace } from './createTrace';

export type TraceOperatorContext = {
  /** Absent without a drawing. The session starts it with a layer, which it makes the active one. */
  trace?: Pick<Trace, 'view' | 'update' | 'finish' | 'release'> & { start: (id?: string) => Promise<void>; canStart: (id?: string) => boolean };
};

/** The commands that make shapes of a picture. */
export const traceOperators: readonly AnyOperator<TraceOperatorContext>[] = defineOperatorsOf((context: TraceOperatorContext) => context.trace, (operator) => [
  operator({
    id: 'trace.start',
    label: 'Turn into shapes',
    modal: 'edit',
    description: 'Shows shapes made of what is painted on the active or specified layer, or of its selected part, which trace.configure changes, until trace.finish keeps them or trace.release drops them.',
    params: z.object({ id: z.string().optional() }).optional(),
    when: (trace, params) => trace.canStart(params?.id),
    run: (trace, params) => trace.start(params?.id)
  }),
  operator({
    id: 'trace.configure',
    label: 'Configure the shapes of the picture',
    description: 'Sets whether areas of color or the lines of a drawing are made of the picture, how much detail areas keep, and how dark lines are at least, both in percent.',
    params: z.object({ kind: z.enum(['areas', 'lines']), detail: z.number().min(0).max(100), darkness: z.number().min(1).max(100) }).partial(),
    when: (trace) => trace.view() !== undefined,
    run: (trace, patch) => trace.update(patch)
  }),
  operator({
    id: 'trace.finish',
    label: 'Keep the shapes of the picture',
    description: 'Puts the shapes that show into a layer of their own, which stands in for that of the picture.',
    when: (trace) => !!trace.view()?.count && !trace.view()?.busy,
    run: async (trace) => { await trace.finish(); }
  }),
  operator({
    id: 'trace.release',
    label: 'Drop the shapes of the picture',
    when: (trace) => trace.view() !== undefined,
    run: (trace) => trace.release()
  })
]);
