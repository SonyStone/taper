// @vitest-environment jsdom
import { outlineBounds, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import type { BentParts } from './bendShapes';
import { createBend } from './createBend';

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

const box: VectorShape = { id: 'box', geometry: { kind: 'rect', width: 60, height: 60 }, matrix: [1, 0, 0, 1, 100, 100], fill: '#000000' };

function mount() {
  const [chosen, choose] = createSignal<readonly VectorShape[]>([box]);
  const [active, setActive] = createSignal(true);
  let shown: BentParts | undefined;
  const putParts = vi.fn(async (_: string, __: BentParts) => ({ status: 'committed' as const }));
  const bend = createRoot((stop) => {
    dispose = stop;
    return createBend({
      active, scale: () => 1, canEdit: () => true,
      shapes: {
        chosen, framed: () => chosen()[0], layerOfChosen: () => 'layer', showParts: (_, parts) => { shown = parts; }, putParts,
        revert: async () => { shown = undefined; }, canvasAction: { enabled: () => true }
      }
    });
  });
  flush();
  return {
    bend, choose, setActive, putParts,
    /** The box around what shows in place of the shape. */
    left: () => shown && Math.round(outlineBounds(shown[0]!.shapes[0]!).left),
    start: async () => { await bend.start(); flush(); },
    drag(from: [number, number], to: [number, number], cancelled = false) {
      bend.canvasAction.run({ x: from[0], y: from[1] });
      bend.canvasAction.move({ x: to[0], y: to[1] });
      bend.canvasAction.end(cancelled);
      flush();
    }
  };
}

it('takes its points, what lies between them and all of it, and goes back through that before it ends', async () => {
  const { bend, start, drag, left, putParts } = mount();
  expect(bend.canvasAction.enabled({ altKey: false, pointerType: 'pen' })).toBe(false);
  await start();
  expect(bend.view()).toMatchObject({ cells: 1, changed: false, letters: false });
  drag([100, 100], [80, 100]);
  expect(left()).toBe(80);
  drag([130, 130], [130, 140]);
  const inside = bend.view()!.warp;
  expect(inside[5]!.y).toBeGreaterThan(120);
  // Beside the grid a drag moves all of it, and a cancelled one nothing.
  drag([300, 300], [310, 300]);
  expect(left()).toBe(90);
  drag([300, 300], [310, 300], true);
  expect(left()).toBe(90);

  bend.step('undo');
  flush();
  expect(bend.view()!.warp).toBe(inside);
  bend.step('redo');
  bend.step('redo');
  flush();
  expect(left()).toBe(90);
  bend.setGrid(3);
  flush();
  expect([bend.view()!.cells, left()]).toEqual([3, 90]);
  // A tap beside the grid keeps it.
  drag([300, 300], [301, 300]);
  await vi.waitFor(() => expect(putParts).toHaveBeenCalledTimes(1));
  expect(putParts.mock.calls[0]).toMatchObject(['layer', [{ id: 'box', shapes: [{ id: 'box', geometry: { kind: 'path' } }] }]]);
  expect(bend.view()).toBeUndefined();
});

it('changes nothing without a bend, and ends with the last undo, another choice, a change of the shapes or another tool', async () => {
  const { bend, start, drag, left, choose, setActive, putParts } = mount();
  await start();
  await bend.finish();
  flush();
  expect([bend.view(), putParts.mock.calls.length]).toEqual([undefined, 0]);

  await start();
  drag([100, 100], [80, 100]);
  expect([bend.step('undo'), bend.step('undo'), bend.step('undo')]).toEqual([true, true, false]);
  flush();
  expect([bend.view(), left()]).toEqual([undefined, undefined]);

  await start();
  choose([structuredClone(box)]);
  flush();
  expect(bend.view()).toBeDefined();
  choose([{ ...box, fill: '#ff0000' }]);
  flush();
  expect(bend.view()).toBeUndefined();

  await start();
  setActive(false);
  flush();
  expect(bend.view()).toBeUndefined();
});
