// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createStrokesAtHand } from './createStrokesAtHand';

it('names the selected strokes once, again to an engine that starts anew, and none once they are let go', () => {
  const [strokes, setStrokes] = createSignal(true);
  const [chosen, setChosen] = createSignal<{ id: string }[]>([]);
  const [ready, setReady] = createSignal(true);
  const send = vi.fn();
  const named = () => send.mock.calls.splice(0).map(([{ ids }]) => ids);
  const dispose = createRoot((dispose) => {
    createStrokesAtHand({ layer: () => ({ id: 'layer', shapes: [], ...(strokes() && { strokes: true }) }), chosen, ready, send });
    return dispose;
  });
  flush();
  expect(named()).toEqual([]);
  setChosen([{ id: 'a' }]);
  flush();
  expect(send).toHaveBeenCalledWith({ type: 'strokes-at-hand', layerId: 'layer', ids: ['a'] });
  expect(named()).toEqual([['a']]);
  // A drag makes new objects of the same strokes.
  setChosen([{ id: 'a' }]);
  flush();
  expect(named()).toEqual([]);
  setReady(false);
  flush();
  setReady(true);
  flush();
  expect(named()).toEqual([['a']]);
  setStrokes(false);
  flush();
  expect(named()).toEqual([[]]);
  setChosen([]);
  flush();
  expect(named()).toEqual([]);
  dispose();
});
