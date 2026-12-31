// Self-describing operator definitions, reactive registry, dispatcher, and Paint session operator set.
export * from './createOperatorRegistry';
export * from '../../shared/operators/defineOperator';
export * from '../../shared/operators/operatorSettlement';
export * from './paintOperators';
export * from './dispatchPropertyWrite';
export { createPaintShortcuts, paintKeymap, type ShortcutBinding, type ShortcutPress } from './createPaintShortcuts';
