// @vitest-environment jsdom
import { outlineBounds, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createParallel } from './createParallel';

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

const box: VectorShape = { id: 'box', geometry: { kind: 'rect', width: 40, height: 40 }, matrix: [1, 0, 0, 1, 100, 100], fill: '#000000' };

function mount() {
  const [chosen, choose] = createSignal<readonly VectorShape[]>([box]);
  const [active, setActive] = createSignal(true);
  let drawn: VectorShape | undefined;
  const insert = vi.fn(async (_: VectorShape, __: boolean) => ({ status: 'committed' as const }));
  const parallel = createRoot((stop) => {
    dispose = stop;
    return createParallel({
      active, scale: () => 2, colors: () => ({ foreground: '#000000', background: '#ffffff' }),
      shapes: { chosen, draw: (shape) => { drawn = shape; }, insert, settings: () => ({ width: 8 }) as never, canvasAction: { enabled: () => true } }
    });
  });
  flush();
  return { parallel, choose, setActive, insert, left: () => drawn && Math.round(outlineBounds(drawn).left), start: async () => { await parallel.start(); flush(); } };
}

it('shows an outline that follows the slider and the pen, and keeps it under what it goes around', async () => {
  const { parallel, left, start, insert } = mount();
  expect(parallel.view()).toBeUndefined();
  expect(parallel.canvasAction.enabled({ altKey: false, pointerType: 'pen' })).toBe(false);
  await start();
  // As far off on the screen, however large it is shown.
  expect(parallel.view()).toMatchObject({ distance: 12, problem: undefined, lines: false });
  expect(left()).toBe(88);
  parallel.update({ distance: 20.4 });
  expect(left()).toBe(80);

  expect(parallel.canvasAction.enabled({ altKey: false, pointerType: 'pen' })).toBe(true);
  parallel.canvasAction.run({ x: 90, y: 120 });
  parallel.canvasAction.move({ x: 70, y: 120 });
  expect(left()).toBe(70);
  parallel.canvasAction.end(true);
  expect(left()).toBe(80);

  await parallel.finish();
  flush();
  expect(insert.mock.calls[0]).toMatchObject([{ stroke: { color: '#000000' } }, true]);
  expect([parallel.view(), left()]).toEqual([undefined, undefined]);
  // The next one is as far off.
  await start();
  expect(parallel.view()?.distance).toBe(20);
});

it('puts an outline over what it lies in, and none where there is no room', async () => {
  const { parallel, left, start, insert } = mount();
  await start();
  parallel.update({ distance: -30 });
  flush();
  expect(parallel.view()).toMatchObject({ distance: -30, problem: 'room' });
  expect(left()).toBeUndefined();
  expect(parallel.finish()).toBeUndefined();
  parallel.update({ distance: -10 });
  await parallel.finish();
  expect(insert.mock.calls).toMatchObject([[{ stroke: { color: '#ffffff' } }, false]]);
});

it('ends with an undo, another choice, a change of the shapes or another tool, but not when they come again', async () => {
  const { parallel, choose, setActive, left, start } = mount();
  await start();
  expect(parallel.step('undo')).toBe(true);
  expect(left()).toBeUndefined();
  expect(parallel.step('undo')).toBe(false);
  await start();
  choose([structuredClone(box)]);
  flush();
  expect(left()).toBe(88);
  for (const end of [() => choose([]), () => choose([{ ...box, fill: '#ff0000' }]), () => setActive(false)]) {
    choose([box]);
    flush();
    await start();
    expect(left()).toBe(88);
    end();
    flush();
    expect(left()).toBeUndefined();
  }
});
