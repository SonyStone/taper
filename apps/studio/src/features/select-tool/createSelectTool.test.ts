// @vitest-environment jsdom
import type { Point } from '@taperpaint/core/camera';
import { ok } from 'neverthrow';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createSelectTool } from './createSelectTool';

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

const press = { pressure: 1, altKey: false, shiftKey: false, samples: [] };
const pixels = (id: string, more: object = {}) => ({ id, kind: 'raster' as const, visible: true, tileCount: 3, ...more });
const vector = (id: string) => pixels(id, { shapes: [{}] });

/** The tool over `nodes`, bottom to top, with `painted` at every place, topmost first, and shapes that `under` names the layer of. */
function mount(nodes: ReturnType<typeof pixels>[], { painted = [], under, holds = false }: { painted?: string[]; under?: string; holds?: boolean } = {}) {
  const [active, setActive] = createSignal(nodes[0]!.id);
  const [revision, setRevision] = createSignal(0);
  let answer!: () => void;
  const asked = new Promise<void>((resolve) => { answer = resolve; });
  const carried = { move: vi.fn<(by: Point) => void>(), end: vi.fn(async (cancelled: boolean) => !cancelled) };
  const shapes = {
    canvasAction: { enabled: () => true, run: vi.fn(), move: vi.fn(), end: vi.fn() },
    under: () => (under ? { layerId: under, shape: {} as never } : undefined),
    holds: () => holds,
    deselect: vi.fn(() => undefined)
  };
  const carry = vi.fn(() => carried);
  const layersAt = vi.fn(async () => (await asked, ok(painted)));
  const selectLayer = vi.fn(async (id: string) => { setActive(id); flush(); });
  const tool = createRoot((stop) => {
    dispose = stop;
    return createSelectTool({
      chosen: () => true, shapes, nodes: () => nodes, activeLayer: active, revision, layersAt, selectLayer,
      selected: () => false,
      boundsOf: async () => ({ left: 0, top: 0, right: 40, bottom: 20 }),
      transform: { carry, active: () => false, carried: () => false },
      toScreen: (point) => point, scale: () => 2, canEdit: () => true, onError: () => {}
    });
  });
  flush();
  const settled = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  };
  return { tool, shapes, carry, carried, layersAt, selectLayer, active, changed: () => { setRevision((count) => count + 1); flush(); }, answered: () => (answer(), settled()), settled };
}

it('selects the layer that is on top with a press, and leaves the drawing as it is', async () => {
  const { tool, carry, selectLayer, answered } = mount([pixels('low'), pixels('high')], { painted: ['high', 'low'] });
  tool.canvasAction.run({ x: 10, y: 10 }, press);
  tool.canvasAction.move({ x: 11, y: 10 }, press);
  tool.canvasAction.end();
  await answered();
  expect(selectLayer).toHaveBeenCalledWith('high');
  expect(carry).not.toHaveBeenCalled();
  expect(tool.outline()).toEqual({ left: 0, top: 0, right: 40, bottom: 20 });
});

it('moves it with a drag by whole pixels, from where the hand was before the layer was found', async () => {
  const { tool, carried, answered, changed, settled } = mount([pixels('one')], { painted: ['one'] });
  tool.canvasAction.run({ x: 10, y: 10 }, press);
  tool.canvasAction.move({ x: 20.4, y: 10 }, press);
  expect(carried.move).not.toHaveBeenCalled();
  await answered();
  expect(carried.move).toHaveBeenLastCalledWith({ x: 10, y: 0 });
  tool.canvasAction.move({ x: 30.6, y: 5 }, press);
  flush();
  expect(carried.move).toHaveBeenLastCalledWith({ x: 21, y: -5 });
  expect(tool.outline()).toEqual({ left: 21, top: -5, right: 61, bottom: 15 });
  tool.canvasAction.end();
  expect(carried.end).toHaveBeenCalledWith(false);
  changed();
  await settled();
  expect(tool.outline()).toEqual({ left: 0, top: 0, right: 40, bottom: 20 });
});

it('ends a drag that was over before the layer was found, and forgets one that was cancelled', async () => {
  const quick = mount([pixels('one')], { painted: ['one'] });
  quick.tool.canvasAction.run({ x: 0, y: 0 }, press);
  quick.tool.canvasAction.move({ x: 50, y: 0 }, press);
  quick.tool.canvasAction.end();
  await quick.answered();
  expect(quick.carried.move).toHaveBeenLastCalledWith({ x: 50, y: 0 });
  expect(quick.carried.end).toHaveBeenCalledWith(false);
  dispose!();

  const cancelled = mount([pixels('one')], { painted: ['one'] });
  cancelled.tool.canvasAction.run({ x: 0, y: 0 }, press);
  cancelled.tool.canvasAction.move({ x: 50, y: 0 }, press);
  cancelled.tool.canvasAction.end(true);
  await cancelled.answered();
  expect(cancelled.carry).not.toHaveBeenCalled();
});

it('takes a layer whose empty pixels are locked, as a transform does', async () => {
  const { tool, active, answered } = mount([pixels('low'), pixels('locked', { alphaLock: true })], { painted: ['locked', 'low'] });
  tool.canvasAction.run({ x: 10, y: 10 }, press);
  tool.canvasAction.end();
  await answered();
  expect(active()).toBe('locked');
});

it.each([
  ['on shapes under nothing else', [pixels('below'), vector('shapes')], { under: 'shapes' }],
  ['on a selected shape under a picture', [vector('shapes'), pixels('above')], { under: 'shapes', holds: true }],
  ['beside shapes in a drawing without pixels', [vector('shapes'), pixels('empty', { tileCount: 0 }), pixels('hidden', { visible: false })], {}]
])('takes hold of shapes at once %s', (_, nodes, over) => {
  const { tool, shapes, layersAt } = mount(nodes, over);
  tool.canvasAction.run({ x: 10, y: 10 }, press);
  expect(shapes.canvasAction.run).toHaveBeenCalledWith({ x: 10, y: 10 }, press);
  tool.canvasAction.move({ x: 30, y: 10 }, press);
  expect(shapes.canvasAction.move).toHaveBeenCalledWith({ x: 30, y: 10 }, press);
  tool.canvasAction.end();
  expect(shapes.canvasAction.end).toHaveBeenCalledWith(false);
  expect(layersAt).not.toHaveBeenCalled();
});

it('looks whether pixels cover a shape, and leaves it and the empty canvas to the shapes otherwise', async () => {
  const covered = mount([vector('shapes'), pixels('above')], { under: 'shapes', painted: ['above', 'shapes'] });
  covered.tool.canvasAction.run({ x: 10, y: 10 }, press);
  covered.tool.canvasAction.end();
  await covered.answered();
  expect(covered.active()).toBe('above');
  expect(covered.shapes.canvasAction.run).not.toHaveBeenCalled();
  dispose!();

  const beside = mount([vector('shapes'), pixels('above')], { painted: [] });
  beside.tool.canvasAction.run({ x: 10, y: 10 }, press);
  beside.tool.canvasAction.move({ x: 90, y: 10 }, press);
  await beside.answered();
  expect(beside.shapes.canvasAction.move).toHaveBeenCalledWith({ x: 90, y: 10 }, press);
  beside.tool.canvasAction.end();
  expect(beside.shapes.canvasAction.end).toHaveBeenCalledWith(false);
});
