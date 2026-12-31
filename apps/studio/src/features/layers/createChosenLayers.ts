import { createMemo, createSignal } from 'solid-js';
import { z } from 'zod';
import { defineOperatorsOf } from '../../shared/operators/defineOperatorsOf';

/**
 * Several layers and folders chosen together, to be moved on the canvas or grouped and deleted in the list of layers,
 * which have one choice in common. The active layer is another matter: it is what is painted on, and it need not be one
 * of these. Those that are gone from the drawing are left out, and are chosen again once undo brings them back.
 */
export function createChosenLayers(options: { nodes: () => readonly { id: string }[] }) {
  const [chosen, setChosen] = createSignal<readonly string[]>([]);
  const ids = createMemo((): readonly string[] => {
    const all = chosen();
    const known = new Set(all.length ? options.nodes().map(({ id }) => id) : []);
    return all.filter((id) => known.has(id));
  }, { equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]) });

  return {
    /** The chosen ones in the order they were chosen in. */
    ids,
    /** Chooses these in place of all others; none to let go of all. */
    choose: (next: readonly string[]) => void setChosen([...new Set(next)]),
    /** Puts one to the chosen ones, or takes it from them. */
    toggle: (id: string) => void setChosen((all) => (all.includes(id) ? all.filter((other) => other !== id) : [...all, id]))
  };
}

export type ChosenLayers = ReturnType<typeof createChosenLayers>;

export type ChosenLayersOperatorContext = { /** Absent without a drawing. */ chosenLayers?: ChosenLayers };

/** The commands of {@link createChosenLayers}. */
export const chosenLayersOperators = defineOperatorsOf((context: ChosenLayersOperatorContext) => context.chosenLayers, (operator) => [
  operator({
    id: 'layer.choose',
    label: 'Choose layers',
    description: 'Chooses several layers and folders to be moved, grouped or deleted together, or none; toggles puts each to the chosen ones or takes it from them. The active layer stays.',
    params: z.object({ ids: z.array(z.string()), toggles: z.boolean().optional() }),
    run: (layers, { ids, toggles }) => (toggles ? ids.forEach(layers.toggle) : layers.choose(ids))
  })
]);
