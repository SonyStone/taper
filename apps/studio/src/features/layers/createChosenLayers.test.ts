// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it } from 'vitest';
import { chosenLayersOperators, createChosenLayers } from './createChosenLayers';

it('chooses, adds and takes away, and leaves out what is gone until it is back', () => {
  const all = ['a', 'b', 'c'].map((id) => ({ id }));
  const [nodes, setNodes] = createSignal(all);
  const chosenLayers = createRoot(() => createChosenLayers({ nodes }));
  const run = (params: object) => {
    chosenLayersOperators[0]!.run({ chosenLayers }, params as never, '');
    flush();
    return chosenLayers.ids();
  };
  expect(run({ ids: ['c', 'a', 'c'] })).toEqual(['c', 'a']);
  expect(run({ ids: ['a', 'b'], toggles: true })).toEqual(['c', 'b']);
  setNodes(all.slice(0, 2));
  flush();
  expect(chosenLayers.ids()).toEqual(['b']);
  setNodes(all);
  flush();
  expect(chosenLayers.ids()).toEqual(['c', 'b']);
  expect(run({ ids: [] })).toEqual([]);
});
