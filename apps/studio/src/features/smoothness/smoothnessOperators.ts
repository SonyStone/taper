import type { AnyOperator } from '../../shared/operators/defineOperator';
import { defineOperatorsOf } from '../../shared/operators/defineOperatorsOf';
import type { SmoothnessLog } from './createSmoothnessLog';

export type SmoothnessOperatorContext = {
  /** Absent without a drawing. */
  smoothness?: SmoothnessLog;
};

/** The commands of the log of what was slow. */
export const smoothnessOperators: readonly AnyOperator<SmoothnessOperatorContext>[] = defineOperatorsOf((context: SmoothnessOperatorContext) => context.smoothness, (operator) => [
  operator({
    id: 'smoothness.toggle',
    label: 'Note when Taper is slow',
    description: 'Turns the smoothness log of this device on or off.',
    run: (log) => log.toggle()
  }),
  operator({
    id: 'smoothness.mark',
    label: 'It lagged here',
    description: 'Notes in the smoothness log of this device that something just felt slow, with how the latest movements went.',
    when: (log) => log.enabled(),
    run: (log) => log.mark()
  }),
  operator({
    id: 'smoothness.export',
    label: 'Save the smoothness log',
    description: 'Saves what the smoothness log of this device has as a JSON file: times, counts and names of tools, nothing of the drawing.',
    run: (log) => log.export()
  }),
  operator({
    id: 'smoothness.clear',
    label: 'Clear the smoothness log',
    run: (log) => log.clear()
  })
]);
